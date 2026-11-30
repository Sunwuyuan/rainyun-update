import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import net from 'node:net';
import {mkdtemp,readFile,writeFile,rename,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {randomBytes} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';

test('OAuth 登录、双账户隔离、多密钥和 Magpie 发布通知',async t=>{
  const dir=await mkdtemp(path.join(os.tmpdir(),'rain-console-'));
  const socket=net.createServer();socket.listen(0,'127.0.0.1');await once(socket,'listening');
  const port=socket.address().port;await new Promise(resolve=>socket.close(resolve));
  const origin=`http://127.0.0.1:${port}`,feed=path.join(dir,'feed.json'),log=path.join(dir,'log');
  const child=spawn(process.execPath,['--import','./tests/provider-fixture.js','server.js'],{env:{...process.env,PORT:String(port),PUBLIC_ORIGIN:origin,DATA_DIR:dir,KEY_ENCRYPTION_KEY:randomBytes(32).toString('base64'),ZEROCAT_CLIENT_ID:'test',ZEROCAT_CLIENT_SECRET:'test-secret',GITHUB_CLIENT_ID:'github-test',GITHUB_CLIENT_SECRET:'github-secret',RELEASE_FEED:feed,TEST_LOG:log},stdio:'ignore'});
  t.after(async()=>{if(child.exitCode===null){const stopped=once(child,'exit');child.kill();await stopped;}await rm(dir,{recursive:true,force:true});});
  const api=(route,cookie='',method='GET',body)=>fetch(origin+route,{method,headers:{Origin:origin,Cookie:cookie,'Content-Type':'application/json'},redirect:'manual',body:body?JSON.stringify(body):undefined});
  for(let i=0;i<80;i++){try{await api('/api/me');break;}catch{await delay(50);}}
  const login=async name=>{
    const start=await api('/auth/login');const consent=new URL(start.headers.get('location'));assert.equal(consent.hostname,'api.zerocat.dev');assert.equal(consent.searchParams.get('code_challenge_method'),'S256');
    const route='/auth/callback?'+new URLSearchParams({state:consent.searchParams.get('state'),code:name});
    const flow=start.headers.getSetCookie()[0].split(';')[0];const cb=await api(route,flow);const session=cb.headers.getSetCookie().find(s=>s.startsWith('session=')).split(';')[0];
    assert.match((await api(route,flow)).headers.get('location'),/invalid/);
    return session;
  };
  const alice=await login('alice'),bob=await login('bob');
  assert.deepEqual(await (await api('/api/me',alice)).json(),{name:'alice',username:'alice',avatar:'https://example.com/alice.png'});
  for(const [token,label] of [['test-legacy','东京账户'],['rainyun_pat_test','test']]) {
    const created=await api('/api/keys',alice,'POST',{token});assert.equal(created.status,201);assert.equal((await created.json()).label,label);
  }
  assert.equal((await api('/api/keys/1',bob,'PATCH',{label:'其他'})).status,404);
  assert.equal((await (await api('/api/keys/1',alice,'PATCH',{label:'生产'})).json()).label,'生产');
  assert.equal((await (await api('/api/keys',alice)).json()).length,2);
  const ghStart=await api('/auth/github');
  const ghAuthorize=new URL(ghStart.headers.get('location'));
  assert.equal(ghAuthorize.origin+ghAuthorize.pathname,'https://github.com/login/oauth/authorize');
  assert.equal(ghAuthorize.searchParams.get('scope'),null);
  const ghRoute='/auth/github/callback?'+new URLSearchParams({state:ghAuthorize.searchParams.get('state'),code:'example'});
  const ghFlow=ghStart.headers.getSetCookie()[0].split(';')[0];
  const ghCallback=await api(ghRoute,ghFlow);
  const ghSession=ghCallback.headers.getSetCookie().find(v=>v.startsWith('session=')).split(';')[0];
  assert.deepEqual(await (await api('/api/me',ghSession)).json(),{name:'Alice',username:'alice',avatar:'https://example.com/github.png'});
  assert.deepEqual(await (await api('/api/keys',ghSession)).json(),[]);
  assert.equal((await api('/api/keys/1/projects',ghSession)).status,404);
  assert.match((await api(ghRoute,ghFlow)).headers.get('location'),/invalid/);
  assert.deepEqual(await (await api('/api/keys',bob)).json(),[]);
  assert.equal((await api('/api/keys/1/projects',bob)).status,404);
  const manage='/api/keys/1/hooks/12';
  assert.equal((await api(manage,bob,'POST',{project:21})).status,404);
  const other=await api('/api/keys/1/hooks/13',alice,'POST',{project:21});assert.equal(other.status,201);
  const otherResult=await fetch((await other.json()).url); assert.equal(otherResult.status,202);
  assert.deepEqual(await otherResult.json(),{status:'submitted',version:'spring'});
  const createHook=async()=>new URL((await (await api(manage,alice,'POST',{project:21})).json()).url).pathname;
  const oldHook=await createHook(), hook=await createHook();
  assert.equal((await api(oldHook)).status,404);
  assert.equal((await api(hook,'','HEAD')).status,405);
  assert.equal((await fetch(origin+hook,{method:'POST'})).status,202);
  assert.deepEqual(JSON.parse(await readFile(log,'utf8')),{release_id:45});
  assert.equal((await api(hook)).status,429);
  assert.equal((await api(manage,alice,'DELETE')).status,204);
  assert.equal((await api(hook)).status,404);
  const rule={mode:'live',project:21};
  assert.equal((await api('/api/keys/1/rules/13',alice,'PUT',rule)).status,400);
  assert.equal((await api('/api/keys/1/rules/13',alice,'PUT',{...rule,mode:'daily',time:'08:15',zone:'Asia/Shanghai'})).status,204);
  assert.equal((await api('/api/keys/1/rules/12',alice,'PUT',rule)).status,204);
  await writeFile(feed+'.tmp',JSON.stringify({id:45,version:'1.0.1'}));await rename(feed+'.tmp',feed);
  let updates='';for(let i=0;i<100&&!updates;i++){updates=await readFile(log,'utf8').catch(()=>'');await delay(30);}
  assert.deepEqual(JSON.parse(updates),{release_id:45});
  assert.equal((await api('/api/keys/1',bob,'DELETE')).status,404);
  assert.equal((await api('/api/keys/1',alice,'DELETE')).status,204);
  assert.equal((await api('/api/logout',alice,'POST')).status,204);
  assert.equal((await api('/api/me',alice)).status,401);
});
