import express from 'express';
import cookies from 'cookie-parser';
import {randomBytes,createHash} from 'node:crypto';
import path from 'node:path';
import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {openStore,hash,seal,unseal} from './store.js';
import {inventory,client,magpieTemplate,nextDaily,submitUpgrade,targetVersion,rainyunFailure} from './updates.js';
import {compareVersions} from '../src/util.js';
import {scheduler} from './worker.js';

process.umask(0o077);
const root=path.dirname(fileURLToPath(import.meta.url));
const origin=new URL(process.env.PUBLIC_ORIGIN||'http://localhost:4381').origin;
const options={httpOnly:true,secure:origin.startsWith('https:'),sameSite:'lax',path:'/'};
const master=Buffer.from(process.env.KEY_ENCRYPTION_KEY||'','base64');
if(master.length!==32) throw Error('KEY_ENCRYPTION_KEY 需要 32 字节的 Base64 密钥');
const db=openStore(process.env.DATA_DIR||path.join(root,'data'));
const decrypt=row=>unseal(row.secret,master,row.uid);
const worker=scheduler(db,decrypt,process.env.RELEASE_FEED||'/var/lib/magpie-release-feed/current.json');
const app=express();app.disable('x-powered-by');app.use(cookies(),express.json({limit:'8kb'}));
const error=(status,message)=>Object.assign(new Error(message),{statusCode:status});
app.use((req,res,next)=>{
  res.set({'X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer','X-Frame-Options':'DENY'});
  if(req.path.startsWith('/api/')||req.path.startsWith('/auth/')) res.set('Cache-Control','no-store');
  const webhookPost=req.method==='POST' && /^\/hooks\/app\/[\w-]{43}$/.test(req.path) && !req.headers.origin;
  if(!webhookPost && req.method!=='GET' && req.method!=='HEAD' && req.headers.origin!==origin) return res.sendStatus(403);
  next();
});
const nonce=()=>randomBytes(32).toString('base64url');
const hookContext=(uid,k,app)=>JSON.stringify(['webhook',uid,Number(k),Number(app)]);
const hookUrl=token=>`${origin}/hooks/app/${token}`;
app.all('/hooks/app/:token',async(req,res)=>{
  res.set({'Cache-Control':'no-store','X-Robots-Tag':'noindex, nofollow'});
  if(!['GET','POST'].includes(req.method)) return res.set('Allow','GET, POST').sendStatus(405);
  const digest=hash(req.params.token);
  const hook=db.prepare('SELECT w.*, keys.uid, keys.secret FROM webhooks w JOIN keys ON keys.id=w.k WHERE digest=?').get(digest);
  if(!hook) return res.sendStatus(404);
  if(!hook.encryptedToken) {
    const recovered=seal(req.params.token,master,hookContext(hook.uid,hook.k,hook.app));
    db.prepare('UPDATE webhooks SET encryptedToken=? WHERE digest=?').run(recovered,digest);
  }
  const now=Date.now();
  if(hook.nextCheck>now) return res.set('Retry-After',String(Math.ceil((hook.nextCheck-now)/1000))).status(429).json({status:'retry_later'});
  db.prepare('UPDATE webhooks SET nextCheck=? WHERE digest=?').run(now+60000,digest);
  return runUpdate(res,client(decrypt(hook)),hook.project,hook.app,hook.template,()=>db.prepare('SELECT 1 FROM webhooks WHERE digest=?').get(digest));
});
async function runUpdate(res,rain,project,appId,template,authorized){
  const apps=(await rain.listApps(project,{maxPages:Infinity})).records;
  const instance=apps.find(a=>a.id===appId && (template===undefined || a.appstore_id===template));
  if(!instance) return res.status(409).json({error:'实例已移除或模板已变更'});
  const {versions,data}=await rain.getTemplate(instance.appstore_id);
  if(data?.disable_update) return res.status(409).json({error:'该模板已关闭升级'});
  const list=versions||[];
  if(!list.some(v=>v.version===instance.version)) return res.status(409).json({error:'无法确定当前版本的升级顺序'});
  let target=targetVersion(list,instance.version);
  if(instance.appstore_id===magpieTemplate && /^\d+\.\d+\.\d+$/.test(instance.version)) {
    target=list.filter(v=>v.is_public && /^\d+\.\d+\.\d+$/.test(v.version) && compareVersions(v.version,instance.version)>0)
      .sort((a,b)=>compareVersions(b.version,a.version))[0];
  }
  if(!target) return res.json({status:'up_to_date',version:instance.version});
  if(!authorized()) return res.sendStatus(404);
  await submitUpgrade(rain,appId,target.id);
  res.status(202).json({status:'submitted',version:target.version});
}
const providers = [
  {
    id:'zerocat', login:'/auth/login', callback:'/auth/callback', cookie:'zc_flow',
    clientId:process.env.ZEROCAT_CLIENT_ID, secret:process.env.ZEROCAT_CLIENT_SECRET,
    authorize:'https://api.zerocat.dev/oauth/authorize', token:'https://api.zerocat.dev/oauth/token', profile:'https://api.zerocat.dev/oauth/userinfo',
    scope:'user:read', identity(user) {
      if(typeof user.openid!=='string'||!user.openid||user.openid.startsWith('github:')) throw Error('Invalid ZeroCat identity');
      return {id:user.openid,name:user.nickname||user.username||user.openid,username:user.username,avatar:user.avatar};
    }
  },
  {
    id:'github', login:'/auth/github', callback:'/auth/github/callback', cookie:'gh_flow',
    clientId:process.env.GITHUB_CLIENT_ID, secret:process.env.GITHUB_CLIENT_SECRET,
    authorize:'https://github.com/login/oauth/authorize', token:'https://github.com/login/oauth/access_token', profile:'https://api.github.com/user',
    identity(user) {
      if(!Number.isSafeInteger(user.id)||user.id<=0||!user.login) throw Error('Invalid GitHub identity');
      return {id:`github:${user.id}`,name:user.name||user.login,username:user.login,avatar:user.avatar_url};
    }
  }
];
for(const provider of providers) {
  const callback=origin+provider.callback;
  const stateKey=state=>hash(`${provider.id}:${state}`);
  app.get(provider.login,(req,res)=>{
    if(!provider.clientId||!provider.secret) return res.redirect(`/?auth=setup-${provider.id}`);
    const state=nonce(),verifier=nonce(),now=Date.now();
    db.prepare('DELETE FROM flows WHERE expires<?').run(now);
    db.prepare('INSERT INTO flows VALUES(?,?,?)').run(stateKey(state),verifier,now+600000);
    res.cookie(provider.cookie,state,{...options,maxAge:600000});
    const query=new URLSearchParams({client_id:provider.clientId,response_type:'code',redirect_uri:callback,state,code_challenge:createHash('sha256').update(verifier).digest('base64url'),code_challenge_method:'S256'});
    if(provider.scope) query.set('scope',provider.scope);
    res.redirect(`${provider.authorize}?${query}`);
  });
  app.get(provider.callback,async(req,res)=>{
    const {state,code}=req.query;
    if(typeof state!=='string'||typeof code!=='string'||state!==req.cookies[provider.cookie]) return res.redirect('/?auth=invalid');
    const flow=db.prepare('DELETE FROM flows WHERE state=? RETURNING *').get(stateKey(state));
    res.clearCookie(provider.cookie,options);
    if(!flow||flow.expires<Date.now()) return res.redirect('/?auth=invalid');
    try {
      const token=await fetch(provider.token,{method:'POST',redirect:'error',signal:AbortSignal.timeout(15000),headers:{Accept:'application/json','Content-Type':'application/json'},body:JSON.stringify({grant_type:'authorization_code',client_id:provider.clientId,client_secret:provider.secret,redirect_uri:callback,code,code_verifier:flow.verifier})});
      const {access_token}=await token.json();if(!token.ok||!access_token) throw Error();
      const info=await fetch(provider.profile,{redirect:'error',signal:AbortSignal.timeout(15000),headers:{Accept:'application/json',Authorization:`Bearer ${access_token}`,'User-Agent':'rainyun-update'}});
      if(!info.ok) throw Error();
      const user=provider.identity(await info.json());
      const avatar=typeof user.avatar==='string' && user.avatar.startsWith('https://') ? user.avatar:null;
      db.prepare(`INSERT INTO users(id,name,avatar,username) VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,avatar=excluded.avatar,username=excluded.username`).run(user.id,user.name,avatar,user.username||null);
      const sid=nonce(),age=30*86400000;db.prepare('DELETE FROM sessions WHERE expires<?').run(Date.now());db.prepare('INSERT INTO sessions VALUES(?,?,?)').run(hash(sid),user.id,Date.now()+age);
      res.cookie('session',sid,{...options,maxAge:age});res.redirect('/');
    }catch{res.redirect('/?auth=failed');}
  });
}
app.get('/api/magpie/history',async(req,res)=>{
  const feed=process.env.RELEASE_FEED||'/var/lib/magpie-release-feed/current.json';
  try {res.json(JSON.parse(await readFile(path.join(path.dirname(feed),'history.json'),'utf8')).entries);}
  catch(e){if(e.code==='ENOENT') return res.status(503).json({error:'版本记录正在同步'});throw e;}
});
app.use('/api',(req,res,next)=>{req.user=db.prepare('SELECT users.* FROM sessions JOIN users ON users.id=uid WHERE token=? AND expires>?').get(hash(req.cookies.session||''),Date.now());if(!req.user) return res.status(401).json({error:'请登录'});next();});
app.get('/api/me',(req,res)=>res.json({name:req.user.name,avatar:req.user.avatar,username:req.user.username}));
app.post('/api/logout',(req,res)=>{db.prepare('DELETE FROM sessions WHERE token=?').run(hash(req.cookies.session));res.clearCookie('session',options).sendStatus(204);});
app.get('/api/keys',(req,res)=>res.json(db.prepare('SELECT id,label,kind FROM keys WHERE uid=? ORDER BY id').all(req.user.id)));
app.post('/api/keys',async(req,res)=>{
  const token=String(req.body.token||'').trim();
  if(!token||token.length>512) throw error(400,'请输入有效密钥');
  const rain=client(token);
  const projects=await inventory(rain);
  const profile=await rain.getUser().catch(()=>null);
  const label=String(profile?.Name||'').trim().slice(0,64)||token.slice(-4);
  const kind=token.startsWith('rainyun_pat_')?'新版':'旧版';
  const {lastInsertRowid:id}=db.prepare('INSERT INTO keys(uid,label,secret,kind) VALUES(?,?,?,?)').run(req.user.id,label,seal(token,master,req.user.id),kind);
  res.status(201).json({id,label,kind,projects});
});
app.use('/api/keys/:id',(req,res,next)=>{req.key=db.prepare('SELECT * FROM keys WHERE id=? AND uid=?').get(req.params.id,req.user.id);if(!req.key) return res.sendStatus(404);next();});
app.patch('/api/keys/:id',(req,res)=>{
  const label=typeof req.body.label==='string'?req.body.label.trim():'';
  if(!label||label.length>64) throw error(400,'名称长度应为 1 至 64 个字符');
  db.prepare('UPDATE keys SET label=? WHERE id=? AND uid=?').run(label,req.key.id,req.user.id);
  res.json({id:req.key.id,label});
});
app.delete('/api/keys/:id',(req,res)=>{db.prepare('DELETE FROM keys WHERE id=? AND uid=?').run(req.key.id,req.user.id);res.sendStatus(204);});
app.post('/api/keys/:id/update/:app',async(req,res)=>{
  const project=req.body?.project, appId=Number(req.params.app);
  if(!Number.isSafeInteger(project)||project<1||!Number.isSafeInteger(appId)||appId<1) throw error(400,'实例参数无效');
  return runUpdate(res,client(decrypt(req.key)),project,appId,undefined,()=>db.prepare('SELECT 1 FROM keys WHERE id=? AND uid=?').get(req.key.id,req.user.id));
});
app.get('/api/keys/:id/hooks/:app',(req,res)=>{
  const row=db.prepare('SELECT encryptedToken FROM webhooks WHERE k=? AND app=?').get(req.key.id,req.params.app);
  const url=row?.encryptedToken ? hookUrl(unseal(row.encryptedToken,master,hookContext(req.user.id,req.key.id,req.params.app))) : null;
  res.json({enabled:Boolean(row),url});
});
app.post('/api/keys/:id/hooks/:app',async(req,res)=>{
  const project=req.body?.project,appId=Number(req.params.app);
  if(!Number.isSafeInteger(project)||project<1||!Number.isSafeInteger(appId)) throw error(400,'实例参数无效');
  const encrypted=token=>seal(token,master,hookContext(req.user.id,req.key.id,appId));
  const token=nonce();
  const rotated=db.prepare('UPDATE webhooks SET digest=?, encryptedToken=? WHERE k=? AND app=? AND project=?').run(hash(token),encrypted(token),req.key.id,appId,project);
  if(rotated.changes) return res.status(201).json({url:hookUrl(token)});
  const apps=(await client(decrypt(req.key)).listApps(project,{maxPages:Infinity})).records;
  const instance=apps.find(a=>a.id===appId);
  if(!instance?.appstore_id) throw error(400,'未找到应用模板');
  db.prepare(`INSERT INTO webhooks(k,app,project,template,digest,encryptedToken) VALUES(?,?,?,?,?,?) ON CONFLICT(k,app) DO UPDATE SET project=excluded.project,template=excluded.template,digest=excluded.digest,encryptedToken=excluded.encryptedToken`).run(req.key.id,appId,project,instance.appstore_id,hash(token),encrypted(token));
  res.status(201).json({url:hookUrl(token)});
});
app.delete('/api/keys/:id/hooks/:app',(req,res)=>{
  db.prepare('DELETE FROM webhooks WHERE k=? AND app=?').run(req.key.id,req.params.app);res.sendStatus(204);
});
app.get('/api/keys/:id/projects',async(req,res)=>{
  const projects=await inventory(client(decrypt(req.key)));const rules=db.prepare('SELECT app,mode,time,zone,status,due FROM rules WHERE k=?').all(req.key.id);
  const hooked=new Set(db.prepare('SELECT app FROM webhooks WHERE k=?').all(req.key.id).map(row=>row.app));
  for(const p of projects) for(const a of p.apps) {a.rule=rules.find(r=>r.app===a.id)||null;a.webhook=hooked.has(a.id);}
  res.json(projects);
});
app.put('/api/keys/:id/rules/:app',async(req,res)=>{
  const k=req.key.id,id=Number(req.params.app);const {mode,project,time='03:00',zone='Asia/Shanghai'}=req.body;
  if(mode==='off'){db.prepare('DELETE FROM rules WHERE k=? AND app=?').run(k,id);return res.sendStatus(204);}
  if(!['live','daily'].includes(mode)||!Number.isSafeInteger(project)||project<1||!Number.isSafeInteger(id)) throw error(400,'规则无效');
  let due;try{due=nextDaily(time,zone);}catch{throw error(400,'时间或时区无效');}
  const api=client(decrypt(req.key));const apps=(await api.listApps(project,{maxPages:Infinity})).records;const a=apps.find(a=>a.id===id);
  if(!a) throw error(404,'未找到此应用');if(mode==='live'&&a.appstore_id!==magpieTemplate) throw error(400,'实时更新仅适用于 Magpie 发布模板');
  db.prepare(`INSERT INTO rules(k,app,project,template,mode,time,zone,due) VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(k,app) DO UPDATE SET project=excluded.project,template=excluded.template,mode=excluded.mode,time=excluded.time,zone=excluded.zone,due=excluded.due,status=''`).run(k,id,project,a.appstore_id,mode,time,zone,mode==='daily'?due:0);
  worker.wake();res.sendStatus(204);
});
app.use('/api',(req,res)=>res.sendStatus(404));app.use(express.static(path.join(root,'dist')));
app.use((err,req,res,next)=>{if(err.name==='RainyunError') return res.status(502).json({error:rainyunFailure(err)});const status=err.statusCode||500;res.status(status).json({error:err.apiCode?`雨云返回 ${err.apiCode}`:status<500?err.message:'服务暂时不可用'});});
app.listen(Number(process.env.PORT||4381),process.env.LISTEN_HOST||'127.0.0.1');
