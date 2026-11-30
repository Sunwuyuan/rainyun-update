import fs from 'node:fs';
import assert from 'node:assert/strict';
let ignoreFirstWrite=true;
const container={id:99,image:'ghcr.io/yetone/magpie:0.1.5155',env:[{key:'KEEP',value:'original'}]};
const original=globalThis.fetch;
globalThis.fetch=async (input,opts={})=>{
  const u=new URL(input);
  if(u.href==='https://github.com/login/oauth/access_token') {
    const body=JSON.parse(opts.body);
    return Response.json(body.code_verifier && body.client_secret==='github-secret' && body.redirect_uri.endsWith('/auth/github/callback') ? {access_token:'github-test-token'} : {error:'invalid'});
  }
  if(u.href==='https://api.github.com/user' && opts.headers.Authorization==='Bearer github-test-token') return Response.json({id:123,login:'alice',name:'Alice',avatar_url:'https://example.com/github.png'});
  if(u.hostname==='api.zerocat.dev') {
    if(u.pathname.endsWith('/token')) {
      const body=JSON.parse(opts.body);
      return Response.json(body.code_verifier && body.client_secret==='test-secret'?{access_token:body.code}:{});
    }
    const id=opts.headers.Authorization.split(' ')[1];return Response.json({openid:id,username:id,nickname:id,avatar:`https://example.com/${id}.png`});
  }
  if(u.hostname!=='api.v2.rainyun.com') return original(input,opts);
  if(!['test-legacy','rainyun_pat_test'].includes(opts.headers['x-api-key']??opts.headers['X-Api-Key'])) return Response.json({code:403},{status:403});
  if(u.pathname==='/product/rca/app/12/' && opts.headers['X-Api-Key']==='rainyun_pat_test') return Response.json({code:30093},{status:403});
  const page=records=>({TotalRecords:records.length,Records:records});
  const objects={
    '/user/': (opts.headers['X-Api-Key']==='test-legacy'?{Name:'东京账户'}:{}),
    '/product/rca/project/':page([{ID:21,name:'东京'}]),
    '/product/rca/app/':page([{id:12,install_name:'Magpie',version:'1.0.0',appstore_id:8197,containers:[{...container,env:null}]},{id:13,install_name:'Other',version:'1.0',appstore_id:2}]),
    '/product/rca/app/12/':{Data:{id:12,project_id:21,version:'0.1.5185',appstore_id:8197,containers:[container]}},
    '/product/rca/app/13/':{Data:{id:13,project_id:21,appstore_id:2,containers:[]}},
    '/product/rca/appstore/2/':{data:{},versions:[{id:80,version:'spring',is_public:true},{id:70,version:'1.0',is_public:true}]},
    '/product/rca/appstore/8197/':{data:{},versions:[{id:45,version:'1.0.1',is_public:true},{id:44,version:'1.0.0',is_public:true}]}
  };
  if(u.pathname==='/product/rca/app/12/99/') {
    const {config_scope,env_list}=JSON.parse(opts.body);
    assert.equal(opts.method,'PATCH');assert.equal(config_scope,'env');assert.deepEqual(env_list[0],{key:'KEEP',value:'original'});
    assert.equal(env_list[1].value,process.env.PUBLIC_ORIGIN+'/hooks/magpie/12');assert.match(env_list[2].value,/^[\w-]{43}$/);
    if(ignoreFirstWrite){ignoreFirstWrite=false;return Response.json({code:200,data:'ok'});}
    assert.notDeepEqual(container.env,env_list);container.env=env_list;container.restart_required=true;return Response.json({code:200,data:'ok'});
  }
  if(u.pathname==='/product/rca/app/12/restart'){
    assert.equal(opts.method,'POST');assert.equal(container.restart_required,true);container.restart_required=false;
    return Response.json({code:200,data:'ok'});
  }
  if(u.pathname==='/product/rca/app/13/upgrade') return Response.json({code:JSON.parse(opts.body).release_id===80?200:400,data:'ok'});
  if(u.pathname==='/product/rca/app/12/upgrade') {fs.appendFileSync(process.env.TEST_LOG,opts.body+'\n');return Response.json({code:200,data:'ok'});}
  return Response.json({code:200,data:objects[u.pathname]});
};
