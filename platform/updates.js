import { DateTime } from 'luxon';
import { RainyunClient } from '../src/rainyun.js';

export const magpieTemplate=8197;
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
      realtime:a.appstore_id===magpieTemplate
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
