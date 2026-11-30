import { readFileSync, watch } from 'node:fs';
import path from 'node:path';
import { client, magpieTemplate, nextDaily, targetVersion, submitUpgrade } from './updates.js';

export function scheduler(db, decrypt, feed) {
  let running=false, requested=false;
  async function tick() {
    requested=true;
    if(running) return;
    running=true;
    try {
      do {
        requested=false;
        let event;
        try { event=JSON.parse(readFileSync(feed,'utf8')); } catch(e) { if(e.code!=='ENOENT') console.error('发布记录读取失败'); }
        const now=Date.now();
        const rules=db.prepare(`SELECT rules.*,keys.uid,keys.secret FROM rules JOIN keys ON keys.id=k WHERE due<=? AND (mode='daily' OR lastRelease<?) ORDER BY due`).all(now,event?.id||0);
        for(const rule of rules) {
          const api=client(decrypt(rule));
          const current=()=>db.prepare('SELECT * FROM rules WHERE k=? AND app=?').get(rule.k,rule.app);
          const unchanged=()=>{const r=current();return r && r.due===rule.due && r.mode===rule.mode && r.time===rule.time && r.zone===rule.zone;};
          try {
            const apps=(await api.listApps(rule.project,{maxPages:Infinity})).records;
            const app=apps.find(a=>a.id===rule.app && a.appstore_id===rule.template);
            if(!app) throw Error('应用已移除或模板已变更');
            const {versions,data}=await api.getTemplate(rule.template);
            if(data?.disable_update) throw Error('模板已关闭更新');
            const list=versions||[];
            let target=targetVersion(list,app.version);
            if(rule.mode==='live') {
              if(rule.template!==magpieTemplate || !event) continue;
              const published=list.find(v=>v.id===event.id && v.version===event.version && v.is_public);
              if(!published) throw Error('新版本暂不可见');
              target=target && published.id>list.find(v=>v.version===app.version)?.id ? published:null;
            }
            if(!list.some(v=>v.version===app.version)) throw Error('无法确定当前版本的升级顺序');
            if(!unchanged()) continue;
            let status='已检查，当前版本无需更新';
            if(target && target.id!==rule.lastRelease) {
              await submitUpgrade(api,app.id,target.id);
              status=`已提交升级至 ${target.version}`;
            }
            if(unchanged()) db.prepare('UPDATE rules SET lastRelease=?, due=?, status=? WHERE k=? AND app=?').run(rule.mode==='live'?event.id:(target?.id??rule.lastRelease),rule.mode==='daily'?nextDaily(rule.time,rule.zone):0,status,rule.k,rule.app);
          } catch(e) {
            const status=e.apiCode?`雨云返回 ${e.apiCode}`:(e.name==='Error'?e.message:'雨云连接失败');
            if(unchanged()) db.prepare('UPDATE rules SET due=?,status=? WHERE k=? AND app=?').run(Date.now()+300000,status,rule.k,rule.app);
          }
        }
      } while(requested);
    } finally {running=false;}
  }
  const wake=()=>tick().catch(()=>console.error('调度执行失败'));
  const timer=setInterval(wake,15000);
  let watcher;
  try { watcher=watch(path.dirname(feed),(_,name)=>{if(name===path.basename(feed)) wake();}); } catch { /* timed recovery */ }
  wake();
  return {wake,close(){clearInterval(timer);watcher?.close();}};
}
