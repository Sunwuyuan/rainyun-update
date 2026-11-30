import express from 'express';
import cookies from 'cookie-parser';
import {randomBytes,createHash} from 'node:crypto';
import path from 'node:path';
import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {openStore,hash,seal,unseal} from './store.js';
import {inventory,client,magpieContainers,magpieTemplate,nextDaily,submitUpgrade,targetVersion,rainyunFailure} from './updates.js';
import {compareVersions} from '../src/util.js';
import {scheduler} from './worker.js';

process.umask(0o077);
const root=path.dirname(fileURLToPath(import.meta.url));
const origin=new URL(process.env.PUBLIC_ORIGIN||'http://localhost:4381').origin;
const options={httpOnly:true,secure:origin.startsWith('https:'),sameSite:'lax',path:'/'};
const master=Buffer.from(process.env.KEY_ENCRYPTION_KEY||'','base64');
if(master.length!==32) throw Error('KEY_ENCRYPTION_KEY 需要 32 字节的 Base64 密钥');
const db=await openStore();
const decrypt=row=>unseal(row.secret,master,row.uid);
const worker=scheduler(db,decrypt,process.env.RELEASE_FEED||'/var/lib/magpie-release-feed/current.json');
const app=express();app.disable('x-powered-by');app.use(cookies(),express.json({limit:'8kb'}));
const error=(status,message)=>Object.assign(new Error(message),{statusCode:status});
app.use((req,res,next)=>{
  res.set({'X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer','X-Frame-Options':'DENY'});
  if(req.path.startsWith('/api/')||req.path.startsWith('/auth/')) res.set('Cache-Control','no-store');
  const webhookPost=req.method==='POST' && /^\/hooks\/(?:app\/[\w-]{43}|magpie\/\d+)$/.test(req.path) && !req.headers.origin;
  if(!webhookPost && req.method!=='GET' && req.method!=='HEAD' && req.headers.origin!==origin) return res.sendStatus(403);
  next();
});
const nonce=()=>randomBytes(32).toString('base64url');
const hookContext=(uid,k,app)=>JSON.stringify(['webhook',uid,Number(k),Number(app)]);
const hookUrl=token=>`${origin}/hooks/app/${token}`;
app.post('/hooks/magpie/:app',handleHook);
app.all('/hooks/app/:token',handleHook);
async function handleHook(req,res){
  res.set({'Cache-Control':'no-store','X-Robots-Tag':'noindex, nofollow'});
  if(!['GET','POST'].includes(req.method)) return res.set('Allow','GET, POST').sendStatus(405);
  const token=req.params.token||/^Bearer ([\w-]{43})$/i.exec(req.get('authorization')||'')?.[1];
  if(!token) return res.sendStatus(401);
  const digest=hash(token);
  const hook=await db.one('SELECT w.*, keys.uid, keys.secret FROM webhooks w JOIN keys ON keys.id=w.k WHERE digest=$1',digest);
  if(!hook || (req.params.app && String(hook.app)!==req.params.app)) return res.sendStatus(404);
  if(!hook.encryptedToken) {
    const recovered=seal(token,master,hookContext(hook.uid,hook.k,hook.app));
    await db.run('UPDATE webhooks SET "encryptedToken"=$1 WHERE digest=$2',recovered,digest);
  }
  const now=Date.now();
  if(hook.nextCheck>now) return res.set('Retry-After',String(Math.ceil((hook.nextCheck-now)/1000))).status(429).json({status:'retry_later'});
  if(!await db.run('UPDATE webhooks SET "nextCheck"=$1 WHERE digest=$2 AND "nextCheck"<=$3',now+60000,digest,now)) return res.status(429).json({status:'retry_later'});
  return runUpdate(res,client(decrypt(hook)),hook.project,hook.app,hook.template,hook.uid,'webhook',()=>db.one('SELECT 1 FROM webhooks WHERE digest=$1',digest),req.params.app?req.body?.version:undefined);
}
async function runUpdate(res,rain,project,appId,template,uid,source,authorized,requested){
  try {
  const apps=(await rain.listApps(project,{maxPages:Infinity})).records;
  const instance=apps.find(a=>a.id===appId && (template===undefined || a.appstore_id===template));
  if(!instance) throw error(409,'实例已移除或模板已变更');
  const {versions,data}=await rain.getTemplate(instance.appstore_id);
  if(data?.disable_update) throw error(409,'该模板已关闭升级');
  const list=versions||[];
  if(!list.some(v=>v.version===instance.version)) throw error(409,'无法确定当前版本的升级顺序');
  let target=targetVersion(list,instance.version);
  if(instance.appstore_id===magpieTemplate && /^\d+\.\d+\.\d+$/.test(instance.version)) {
    target=list.filter(v=>v.is_public && /^\d+\.\d+\.\d+$/.test(v.version) && compareVersions(v.version,instance.version)>0)
      .sort((a,b)=>compareVersions(b.version,a.version))[0];
  }
  if(requested!==undefined){
    const version=typeof requested==='string'?requested.replace(/^v/,''):'';
    if(!/^\d+\.\d+\.\d+$/.test(version)) throw error(400,'无效的 Magpie 版本号');
    if(compareVersions(version,instance.version)>0){
      target=list.find(v=>v.is_public && v.version===version);
      if(!target) throw error(409,'雨云模板尚未发布请求的版本，请稍后重试');
    } else target=null;
  }
  if(!target) {
    await db.log(uid,appId,source,`当前已是最新版本 ${instance.version}`);
    return res.json({status:'up_to_date',version:instance.version});
  }
  if(!await authorized()) return res.sendStatus(404);
  await submitUpgrade(rain,appId,target.id);
  await db.log(uid,appId,source,`已提交升级：${instance.version} → ${target.version}`);
  res.status(202).json({status:'submitted',version:target.version});
  } catch(e){
    await db.log(uid,appId,source,e.statusCode?e.message:e.name==='RainyunError'?rainyunFailure(e):'更新检查失败');
    throw e;
  }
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
  app.get(provider.login,async(req,res)=>{
    if(!provider.clientId||!provider.secret) return res.redirect(`/?auth=setup-${provider.id}`);
    const state=nonce(),verifier=nonce(),now=Date.now();
    await db.run('DELETE FROM flows WHERE expires<$1',now);
    await db.run('INSERT INTO flows VALUES($1,$2,$3)',stateKey(state),verifier,now+600000);
    res.cookie(provider.cookie,state,{...options,maxAge:600000});
    const query=new URLSearchParams({client_id:provider.clientId,response_type:'code',redirect_uri:callback,state,code_challenge:createHash('sha256').update(verifier).digest('base64url'),code_challenge_method:'S256'});
    if(provider.scope) query.set('scope',provider.scope);
    res.redirect(`${provider.authorize}?${query}`);
  });
  app.get(provider.callback,async(req,res)=>{
    const {state,code}=req.query;
    if(typeof state!=='string'||typeof code!=='string'||state!==req.cookies[provider.cookie]) return res.redirect('/?auth=invalid');
    const flow=await db.one('DELETE FROM flows WHERE state=$1 RETURNING *',stateKey(state));
    res.clearCookie(provider.cookie,options);
    if(!flow||flow.expires<Date.now()) return res.redirect('/?auth=invalid');
    try {
      const token=await fetch(provider.token,{method:'POST',redirect:'error',signal:AbortSignal.timeout(15000),headers:{Accept:'application/json','Content-Type':'application/json'},body:JSON.stringify({grant_type:'authorization_code',client_id:provider.clientId,client_secret:provider.secret,redirect_uri:callback,code,code_verifier:flow.verifier})});
      const {access_token}=await token.json();if(!token.ok||!access_token) throw Error();
      const info=await fetch(provider.profile,{redirect:'error',signal:AbortSignal.timeout(15000),headers:{Accept:'application/json',Authorization:`Bearer ${access_token}`,'User-Agent':'rainyun-update'}});
      if(!info.ok) throw Error();
      const user=provider.identity(await info.json());
      const avatar=typeof user.avatar==='string' && user.avatar.startsWith('https://') ? user.avatar:null;
      await db.run(`INSERT INTO users(id,name,avatar,username) VALUES($1,$2,$3,$4) ON CONFLICT(id) DO UPDATE SET name=excluded.name,avatar=excluded.avatar,username=excluded.username`,user.id,user.name,avatar,user.username||null);
      const sid=nonce(),age=30*86400000;await db.run('DELETE FROM sessions WHERE expires<$1',Date.now());await db.run('INSERT INTO sessions VALUES($1,$2,$3)',hash(sid),user.id,Date.now()+age);
      res.cookie('session',sid,{...options,maxAge:age});res.redirect('/');
    }catch{res.redirect('/?auth=failed');}
  });
}
app.get('/api/magpie/history',async(req,res)=>{
  const feed=process.env.RELEASE_FEED||'/var/lib/magpie-release-feed/current.json';
  try {res.json(JSON.parse(await readFile(path.join(path.dirname(feed),'history.json'),'utf8')).entries);}
  catch(e){if(e.code==='ENOENT') return res.status(503).json({error:'版本记录正在同步'});throw e;}
});
app.use('/api',async(req,res,next)=>{req.user=await db.one('SELECT users.* FROM sessions JOIN users ON users.id=uid WHERE token=$1 AND expires>$2',hash(req.cookies.session||''),Date.now());if(!req.user) return res.status(401).json({error:'请登录'});next();});
app.get('/api/history',async(req,res)=>{
  const before=req.query.before;
  if(before!==undefined && !/^[1-9]\d{0,17}$/.test(before)) throw error(400,'无效分页参数');
  const entries=await db.all('SELECT id,app,source,message,created_at FROM update_history WHERE uid=$1 AND ($2::bigint IS NULL OR id<$2) ORDER BY id DESC LIMIT 51',req.user.id,before??null);
  res.json({entries:entries.slice(0,50),more:entries.length>50});
});
app.get('/api/me',async(req,res)=>res.json({name:req.user.name,avatar:req.user.avatar,username:req.user.username}));
app.post('/api/logout',async(req,res)=>{await db.run('DELETE FROM sessions WHERE token=$1',hash(req.cookies.session));res.clearCookie('session',options).sendStatus(204);});
app.get('/api/keys',async(req,res)=>res.json(await db.all('SELECT id,label,kind FROM keys WHERE uid=$1 ORDER BY id',req.user.id)));
app.post('/api/keys',async(req,res)=>{
  const token=String(req.body.token||'').trim();
  if(!token||token.length>512) throw error(400,'请输入有效密钥');
  const rain=client(token);
  const projects=await inventory(rain);
  const profile=await rain.getUser().catch(()=>null);
  const label=String(profile?.Name||'').trim().slice(0,64)||token.slice(-4);
  const kind=token.startsWith('rainyun_pat_')?'新版':'旧版';
  const {id}=await db.one('INSERT INTO keys(uid,label,secret,kind) VALUES($1,$2,$3,$4) RETURNING id',req.user.id,label,seal(token,master,req.user.id),kind);
  res.status(201).json({id,label,kind,projects});
});
app.use('/api/keys/:id',async(req,res,next)=>{req.key=await db.one('SELECT * FROM keys WHERE id=$1 AND uid=$2',req.params.id,req.user.id);if(!req.key) return res.sendStatus(404);next();});
app.patch('/api/keys/:id',async(req,res)=>{
  const label=typeof req.body.label==='string'?req.body.label.trim():'';
  if(!label||label.length>64) throw error(400,'名称长度应为 1 至 64 个字符');
  await db.run('UPDATE keys SET label=$1 WHERE id=$2 AND uid=$3',label,req.key.id,req.user.id);
  res.json({id:req.key.id,label});
});
app.delete('/api/keys/:id',async(req,res)=>{await db.run('DELETE FROM keys WHERE id=$1 AND uid=$2',req.key.id,req.user.id);res.sendStatus(204);});
app.post('/api/keys/:id/update/:app',async(req,res)=>{
  const project=req.body?.project, appId=Number(req.params.app);
  if(!Number.isSafeInteger(project)||project<1||!Number.isSafeInteger(appId)||appId<1) throw error(400,'实例参数无效');
  return runUpdate(res,client(decrypt(req.key)),project,appId,undefined,req.user.id,'manual',()=>db.one('SELECT 1 FROM keys WHERE id=$1 AND uid=$2',req.key.id,req.user.id));
});
app.get('/api/keys/:id/hooks/:app',async(req,res)=>{
  const row=await db.one('SELECT "encryptedToken" FROM webhooks WHERE k=$1 AND app=$2',req.key.id,req.params.app);
  const url=row?.encryptedToken ? hookUrl(unseal(row.encryptedToken,master,hookContext(req.user.id,req.key.id,req.params.app))) : null;
  res.json({enabled:Boolean(row),url});
});
app.post('/api/keys/:id/hooks/:app',async(req,res)=>{
  const project=req.body?.project,appId=Number(req.params.app);
  if(!Number.isSafeInteger(project)||project<1||!Number.isSafeInteger(appId)) throw error(400,'实例参数无效');
  const encrypted=token=>seal(token,master,hookContext(req.user.id,req.key.id,appId));
  const token=nonce();
  const rotated=await db.run('UPDATE webhooks SET digest=$1, "encryptedToken"=$2 WHERE k=$3 AND app=$4 AND project=$5',hash(token),encrypted(token),req.key.id,appId,project);
  if(rotated) return res.status(201).json({url:hookUrl(token)});
  const apps=(await client(decrypt(req.key)).listApps(project,{maxPages:Infinity})).records;
  const instance=apps.find(a=>a.id===appId);
  if(!instance?.appstore_id) throw error(400,'未找到应用模板');
  await db.run(`INSERT INTO webhooks(k,app,project,template,digest,"encryptedToken") VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(k,app) DO UPDATE SET project=excluded.project,template=excluded.template,digest=excluded.digest,"encryptedToken"=excluded."encryptedToken"`,req.key.id,appId,project,instance.appstore_id,hash(token),encrypted(token));
  res.status(201).json({url:hookUrl(token)});
});
async function configureRequest(rain,method,path,options){
  try {return await rain.request(method,path,options);}
  catch(e){
    if(e.name!=='RainyunError' || (method==='GET' && Number(e.apiCode)===30093)) throw e;
    const stage=method==='GET'?'读取容器详情':'写入容器环境变量';
    const permission=method==='PATCH' && (e.status===403||Number(e.apiCode)===403)?'；请检查 rca:app:write 权限':'';
    throw error(424,`${stage}失败：${rainyunFailure(e)}${permission}`);
  }
}
app.post('/api/keys/:id/hooks/:app/configure',async(req,res)=>{
  const id=Number(req.params.app),project=req.body?.project;
  if(!Number.isSafeInteger(id)||id<1||!Number.isSafeInteger(project)||project<1) throw error(400,'实例参数无效');
  const rain=client(decrypt(req.key));
  let instance,detailUnavailable=false;
  try {
    const detail=await configureRequest(rain,'GET',`/product/rca/app/${id}/`);
    instance=detail?.Data??detail;
    if(instance?.project_id!==project) throw error(404,'未找到此应用');
  } catch(e){
    if(Number(e.apiCode)!==30093) throw e;
    detailUnavailable=true;
    const apps=await rain.listApps(project,{maxPages:Infinity});
    instance=apps.records.find(a=>a.id===id);
  }
  if(instance?.id!==id) throw error(404,'未找到此应用');
  const containers=magpieContainers(instance);
  if(containers.length!==1) throw error(409,'无法确定唯一的 Magpie 容器');
  const container=containers[0];
  // Hook configuration can be prepared independently of the running binary version.
  const completeEnv=Array.isArray(container.env) && container.env.every(e=>e?.key && typeof e.value==='string' && !/^[*•]+$/.test(e.value));
  if(!detailUnavailable && !completeEnv) throw error(409,'无法完整读取环境变量，请检查雨云密钥权限');
  const k=req.key.id, context=hookContext(req.user.id,k,id), token=nonce();
  await db.run(`INSERT INTO webhooks(k,app,project,template,digest,"encryptedToken") VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(k,app) DO NOTHING`,k,id,project,instance.appstore_id,hash(token),seal(token,master,context));
  const hook=await db.one('SELECT digest,"encryptedToken" FROM webhooks WHERE k=$1 AND app=$2 AND template=$3 AND project=$4',k,id,instance.appstore_id,project);
  if(!hook?.encryptedToken) throw error(409,'请先轮换已有 Webhook，再一键配置');
  const credential=unseal(hook.encryptedToken,master,context);
  // A list response can omit secrets even when its env array is populated.
  if(detailUnavailable) return res.json({url:hookUrl(credential),manual:true});
  const settings={MAGPIE_UPDATE_HOOK:`${origin}/hooks/magpie/${id}`,MAGPIE_UPDATE_HOOK_TOKEN:credential};
  const matchesSettings=env=>Array.isArray(env) && Object.entries(settings).every(([key,value])=>{
    const entries=env.filter(e=>e.key===key);
    return entries.length===1 && entries[0].value===value;
  });
  const changed=!matchesSettings(container.env);
  if(changed){
    const env_list=container.env.filter(e=>!Object.hasOwn(settings,e.key)).concat(Object.entries(settings).map(([key,value])=>({key,value})));
    await configureRequest(rain,'PATCH',`/product/rca/app/${id}/${container.id}/`,{body:{config_scope:'env',env_list}});
    const readback=await configureRequest(rain,'GET',`/product/rca/app/${id}/`);
    const saved=(readback?.Data??readback)?.containers?.find(c=>c.id===container.id);
    if(!matchesSettings(saved?.env)) throw error(409,'雨云已受理写入，但回读未确认 Webhook 地址和 Token。请稍后重试，或复制链接到 Magpie 设置中。');
  }
  if(!await db.one('SELECT 1 FROM webhooks WHERE digest=$1',hook.digest)) throw error(409,'链接在配置期间已变更，请重新配置');
  const restartRequested=changed || container.restart_required===true || instance.restart_required===true;
  if(restartRequested){
    try {await rain.restartApp(id);}
    catch(e){
      if(e.name!=='RainyunError') throw e;
      const hint=e.status===403?'；请检查 rca:app:control 权限':'';
      throw error(424,`Webhook 配置已保存，重启请求未获确认：${rainyunFailure(e)}${hint}`);
    }
  }
  res.json({url:hookUrl(credential),restartRequested});
});
app.delete('/api/keys/:id/hooks/:app',async(req,res)=>{
  await db.run('DELETE FROM webhooks WHERE k=$1 AND app=$2',req.key.id,req.params.app);res.sendStatus(204);
});
app.get('/api/keys/:id/projects',async(req,res)=>{
  const projects=await inventory(client(decrypt(req.key)));const rules=await db.all('SELECT app,mode,time,zone,status,due FROM rules WHERE k=$1',req.key.id);
  const hooked=new Set((await db.all('SELECT app FROM webhooks WHERE k=$1',req.key.id)).map(row=>row.app));
  for(const p of projects) for(const a of p.apps) {a.rule=rules.find(r=>r.app===a.id)||null;a.webhook=hooked.has(a.id);}
  res.json(projects);
});
app.put('/api/keys/:id/rules/:app',async(req,res)=>{
  const k=req.key.id,id=Number(req.params.app);const {mode,project,time='03:00',zone='Asia/Shanghai'}=req.body;
  if(mode==='off'){await db.run('DELETE FROM rules WHERE k=$1 AND app=$2',k,id);return res.sendStatus(204);}
  if(!['live','daily'].includes(mode)||!Number.isSafeInteger(project)||project<1||!Number.isSafeInteger(id)) throw error(400,'规则无效');
  let due;try{due=nextDaily(time,zone);}catch{throw error(400,'时间或时区无效');}
  const api=client(decrypt(req.key));const apps=(await api.listApps(project,{maxPages:Infinity})).records;const a=apps.find(a=>a.id===id);
  if(!a) throw error(404,'未找到此应用');if(mode==='live'&&a.appstore_id!==magpieTemplate) throw error(400,'实时更新仅适用于 Magpie 发布模板');
  await db.run(`INSERT INTO rules(k,app,project,template,mode,time,zone,due) VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT(k,app) DO UPDATE SET project=excluded.project,template=excluded.template,mode=excluded.mode,time=excluded.time,zone=excluded.zone,due=excluded.due,status=''`,k,id,project,a.appstore_id,mode,time,zone,mode==='daily'?due:0);
  worker.wake();res.sendStatus(204);
});
app.use('/api',async(req,res)=>res.sendStatus(404));app.use(express.static(path.join(root,'dist')));
app.use((err,req,res,next)=>{if(err.name==='RainyunError') return res.status(502).json({error:rainyunFailure(err)});const status=err.statusCode||500;res.status(status).json({error:err.apiCode?`雨云返回 ${err.apiCode}`:status<500?err.message:'服务暂时不可用'});});
app.listen(Number(process.env.PORT||4381),process.env.LISTEN_HOST||'127.0.0.1');
