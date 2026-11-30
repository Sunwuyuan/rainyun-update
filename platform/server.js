import express from 'express';
import cookies from 'cookie-parser';
import {randomBytes,createHash} from 'node:crypto';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {openStore,hash,seal,unseal} from './store.js';
import {inventory,client,magpieTemplate,nextDaily} from './updates.js';
import {scheduler} from './worker.js';

process.umask(0o077);
const root=path.dirname(fileURLToPath(import.meta.url));
const origin=new URL(process.env.PUBLIC_ORIGIN||'http://localhost:4381').origin;
const callback=origin+'/auth/callback';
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
  if(req.method!=='GET' && req.method!=='HEAD' && req.headers.origin!==origin) return res.sendStatus(403);
  next();
});
const nonce=()=>randomBytes(32).toString('base64url');
const provider='https://api.zerocat.dev/oauth';
app.get('/auth/login',(req,res)=>{
  if(!process.env.ZEROCAT_CLIENT_ID||!process.env.ZEROCAT_CLIENT_SECRET) return res.redirect('/?auth=setup');
  const state=nonce(),verifier=nonce(),now=Date.now();
  db.prepare('DELETE FROM flows WHERE expires<?').run(now);
  db.prepare('INSERT INTO flows VALUES(?,?,?)').run(hash(state),verifier,now+600000);
  res.cookie('zc_flow',state,{...options,maxAge:600000});
  const query=new URLSearchParams({client_id:process.env.ZEROCAT_CLIENT_ID,response_type:'code',redirect_uri:callback,scope:'user:read',state,code_challenge:createHash('sha256').update(verifier).digest('base64url'),code_challenge_method:'S256'});
  res.redirect(`${provider}/authorize?${query}`);
});
app.get('/auth/callback',async(req,res)=>{
  const {state,code}=req.query;
  if(typeof state!=='string'||typeof code!=='string'||state!==req.cookies.zc_flow) return res.redirect('/?auth=invalid');
  const flow=db.prepare('DELETE FROM flows WHERE state=? RETURNING *').get(hash(state));res.clearCookie('zc_flow',options);
  if(!flow||flow.expires<Date.now()) return res.redirect('/?auth=invalid');
  try {
    const token=await fetch(provider+'/token',{method:'POST',redirect:'error',signal:AbortSignal.timeout(15000),headers:{'Content-Type':'application/json'},body:JSON.stringify({grant_type:'authorization_code',client_id:process.env.ZEROCAT_CLIENT_ID,client_secret:process.env.ZEROCAT_CLIENT_SECRET,redirect_uri:callback,code,code_verifier:flow.verifier})});
    const {access_token}=await token.json();if(!token.ok||!access_token) throw Error();
    const info=await fetch(provider+'/userinfo',{redirect:'error',signal:AbortSignal.timeout(15000),headers:{Authorization:`Bearer ${access_token}`}});const user=await info.json();
    if(!info.ok||typeof user.openid!=='string'||!user.openid) throw Error();
    const avatar = typeof user.avatar === 'string' && user.avatar.startsWith('https://') ? user.avatar : null;
    db.prepare(`INSERT INTO users(id,name,avatar,username) VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,avatar=excluded.avatar,username=excluded.username`).run(user.openid,user.nickname||user.username||user.openid,avatar,user.username||null);
    const sid=nonce(),age=30*86400000;db.prepare('DELETE FROM sessions WHERE expires<?').run(Date.now());db.prepare('INSERT INTO sessions VALUES(?,?,?)').run(hash(sid),user.openid,Date.now()+age);
    res.cookie('session',sid,{...options,maxAge:age});res.redirect('/');
  } catch {res.redirect('/?auth=failed');}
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
app.get('/api/keys/:id/projects',async(req,res)=>{
  const projects=await inventory(client(decrypt(req.key)));const rules=db.prepare('SELECT app,mode,time,zone,status,due FROM rules WHERE k=?').all(req.key.id);
  for(const p of projects) for(const a of p.apps) a.rule=rules.find(r=>r.app===a.id)||null;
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
app.use((err,req,res,next)=>{const status=err.statusCode||(err.apiCode?422:500);res.status(status).json({error:err.apiCode?`雨云返回 ${err.apiCode}`:status<500?err.message:'服务暂时不可用'});});
app.listen(Number(process.env.PORT||4381),process.env.LISTEN_HOST||'127.0.0.1');
