import { DateTime } from 'luxon';
import { RainyunClient } from '../src/rainyun.js';

export const magpieTemplate=8197;
export function magpieContainers(app){
  return (app.containers||[]).filter(c=>/^ghcr\.io\/yetone\/magpie(?:[:@]|$)/i.test(c.image));
}
const submissions=new Map();
export async function submitUpgrade(api,app,release) {
  const key=`${app}/${release}`;
  const previous=submissions.get(key);
  if(previous) return previous;
  const operation=api.upgradeApp(app,release);
  submissions.set(key,operation);
  try {
    await operation;
    setTimeout(()=>submissions.delete(key),300000).unref();
  } catch(e){submissions.delete(key);throw e;}
}
export function nextDaily(time,zone,now=Date.now()) {
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) throw Error('请选择有效时间');
  const local=DateTime.fromMillis(now,{zone});
  if (!local.isValid) throw Error('请选择有效时区');
  const [hour,minute]=time.split(':').map(Number);
  let next=local.set({hour,minute,second:0,millisecond:0});
  if (next.toMillis()<=now) next=local.plus({days:1}).set({hour,minute,second:0,millisecond:0});
  return next.toMillis();
}
export function client(token) { return new RainyunClient({apiKey:token,retries:0,timeoutMs:15000}); }
export async function inventory(api) {
  const projects=(await api.listProjects({maxPages:Infinity})).records;
  const result=[];
  for (const p of projects) {
    const id=Number(p.ID??p.id);
    const apps=(await api.listApps(id,{maxPages:Infinity})).records;
    result.push({id,name:p.name,region:p.region?.chinese_name,apps:apps.map(a=>({
      id:a.id,name:a.install_name||a.appstore?.title,template:a.appstore_id,version:a.version,status:a.status,
      magpie:magpieContainers(a).length>0, realtime:a.appstore_id===magpieTemplate
    }))});
  }
  return result;
}
export function targetVersion(versions,current) {
  const installed=versions.find(v=>v.version===current);
  const eligible=versions.filter(v=>v.is_public && v.id>(installed?.id??0) && v.version!==current);
  // Release IDs establish publication order even for non-semver templates.
  // Avoid switching opaque channels when the installed release has disappeared.
  if (!installed) return null;
  return eligible.sort((a,b)=>b.id-a.id)[0];
}

export function rainyunFailure(error) {
  if(error.name!=='RainyunError') return error.name==='Error'?error.message:'更新检查发生内部错误';
  const reason=error.details?.reason;
  if(['TimeoutError','UND_ERR_CONNECT_TIMEOUT','ETIMEDOUT'].includes(reason)) return '请求雨云 API 超时';
  if(['EAI_AGAIN','ENOTFOUND'].includes(reason)) return '无法解析雨云 API 域名';
  if(reason) return '连接雨云 API 失败（'+reason+'）';
  const hints={401:'认证失败',403:'请求被拒绝，请检查密钥权限',429:'请求过于频繁'};
  return `雨云 API ${hints[error.status]||'请求失败'}（HTTP ${error.status??'未知'}${error.apiCode!=null?'，接口码 '+error.apiCode:''}）`;
}
