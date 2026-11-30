<script setup>
import AppWebhook from './AppWebhook.vue';
import UpdateHistory from './UpdateHistory.vue';
import MagpieHistory from './MagpieHistory.vue';
import {ref,onMounted,onUnmounted,computed} from 'vue';
const user=ref(null),ready=ref(false),keys=ref([]),selected=ref(null),projects=ref([]),busy=ref(false),saving=ref(false),error=ref(''),dialog=ref(''),label=ref(''),token=ref(''),query=ref(''),active=ref(null),mode=ref('off'),time=ref('03:00'),zone=ref('Asia/Shanghai');
let request=0;
function routePage(){return ({'#/history':'history','#/keys':'keys','#/magpie':'magpie'})[location.hash]||'apps';}
const page=ref(routePage());
const failures=ref([]);
const navigation=ref(null);
const drawerOpen=ref(false);
function openNavigation(){navigation.value.showModal();drawerOpen.value=true;}
function navigate(){navigation.value?.close();page.value=routePage();}
onMounted(()=>window.addEventListener('hashchange',navigate));
onUnmounted(()=>window.removeEventListener('hashchange',navigate));
const avatarFailed=ref(false);
const current=computed(()=>keys.value.find(k=>k.id===selected.value));
const projectFilter=ref('');
const projectKey=p=>`${p.keyId}-${p.id}`;
const visible=computed(()=>projects.value.filter(p=>!projectFilter.value || projectKey(p)===projectFilter.value).map(p=>({...p,apps:p.apps.filter(a=>`${p.keyLabel} ${p.name} ${a.name} ${a.version}`.toLowerCase().includes((query.value||'').toLowerCase()))})).filter(p=>p.apps.length||!query.value));
const zones=Array.from(new Set(['Asia/Shanghai',Intl.DateTimeFormat().resolvedOptions().timeZone,...Intl.supportedValuesOf('timeZone')]));
async function api(path,method='GET',body){
  let response;
  try {
    response=await fetch('/api/'+path,{method,headers:body?{'Content-Type':'application/json'}:undefined,body:body?JSON.stringify(body):undefined});
  } catch {throw Error('无法连接 RCA Update，请检查网络后重试');}
  if(response.status===204) return null;
  const payload=await response.json().catch(()=>null);
  if(!response.ok){
    if(response.status===401) user.value=null;
    const hints={401:'登录已过期，请重新登录',403:'本站拒绝了请求',404:'找不到请求的资源',502:'网关无法连接服务',504:'网关等待服务响应超时'};
    throw Error(payload?.error||`${hints[response.status]||'服务未能处理请求'}（HTTP ${response.status}）`);
  }
  if(payload===null) throw Error(`服务返回了无效响应（HTTP ${response.status}）`);
  return payload;
}
async function load(){
  const seq=++request;
  busy.value=true;
  const sources=[...keys.value];
  const results=await Promise.allSettled(sources.map(k=>api(`keys/${k.id}/projects`)));
  if(seq!==request)return;
  projects.value=[];failures.value=[];
  results.forEach((result,i)=>{
    const k=sources[i];
    if(result.status==='rejected') failures.value.push(`${k.label}：${result.reason.message}`);
    else projects.value.push(...result.value.map(p=>({...p,keyId:k.id,keyLabel:k.label})));
  });
  if(!projects.value.some(p=>projectKey(p)===projectFilter.value)) projectFilter.value='';
  busy.value=false;
}
async function init(){try{user.value=await api('me');keys.value=await api('keys');await load();}catch(e){if(user.value)error.value=e.message;}finally{ready.value=true;}}
onMounted(()=>{const auth=new URLSearchParams(location.search).get('auth');if(auth){error.value=auth==='setup-github'?'GitHub 登录尚未配置':auth==='setup-zerocat'?'ZeroCat 登录尚未配置':'登录未完成，请重试';history.replaceState({},'','/');}init();});
function add(){label.value='';token.value='';dialog.value='key';}
async function updateNow(project,app){
  if(app.updating) return;
  app.updating=true;app.updateResult='';
  try {
    const response=await api(`keys/${project.keyId}/update/${app.id}`,'POST',{project:project.id});
    app.updateResult=response.status==='submitted'?`已提交升级至 ${response.version}`:`当前已是最新版本 ${response.version}`;
  } catch(e){app.updateResult=e.message;}
  finally{app.updating=false;}
}
function edit(p,a){active.value={keyId:p.keyId,project:p.id,app:a};mode.value=a.rule?.mode||'off';time.value=a.rule?.time||'03:00';zone.value=a.rule?.zone||Intl.DateTimeFormat().resolvedOptions().timeZone;dialog.value='rule';}
function keyAction(k,action){selected.value=k.id;label.value=k.label;dialog.value=action;}
async function submit(){
  saving.value=true;
  try{
    if(dialog.value==='key'){
      const k=await api('keys','POST',{token:token.value});
      keys.value.push({id:k.id,label:k.label});token.value='';
    }else if(dialog.value==='rename'){
      const k=await api(`keys/${selected.value}`,'PATCH',{label:label.value});current.value.label=k.label;
    }else if(dialog.value==='remove'){
      await api(`keys/${selected.value}`,'DELETE');keys.value=keys.value.filter(k=>k.id!==selected.value);
    }else{
      await api(`keys/${active.value.keyId}/rules/${active.value.app.id}`,'PUT',{project:active.value.project,mode:mode.value,time:time.value,zone:zone.value});
    }
    dialog.value='';await load();
  }catch(e){error.value=e.message;}finally{saving.value=false;}
}
async function logout(){try{await api('logout','POST');location.reload();}catch(e){error.value=e.message;}}
</script>
<template><v-app><header><div class="brand"><v-btn v-if="user" icon="mdi-menu" variant="text" aria-label="打开导航菜单" aria-controls="site-navigation" :aria-expanded="drawerOpen" @click="openNavigation"/>雨云 RCA Update</div>
<v-menu v-if="user" location="bottom end" :offset="8">
  <template #activator="{props}"><v-btn v-bind="props" icon variant="text" aria-label="账户菜单"><v-avatar size="36" color="primary"><img v-if="user.avatar && !avatarFailed" :src="user.avatar" alt="" referrerpolicy="no-referrer" class="user-avatar" @error="avatarFailed=true"/><v-icon v-else icon="mdi-account" aria-hidden="true"/></v-avatar></v-btn></template>
  <v-list min-width="190" density="comfortable" rounded="lg"><v-list-item :title="user.name" :subtitle="user.username ? '@'+user.username : '当前账户'"/><v-divider/><v-list-item prepend-icon="mdi-logout" title="注销" @click="logout"/></v-list>
</v-menu></header>
<dialog v-if="user" id="site-navigation" ref="navigation" class="drawer" aria-label="页面导航" @close="drawerOpen=false" @click="e=>{if(e.target===navigation && e.clientX>=navigation.getBoundingClientRect().right)navigation.close()}">
  <div class="drawer-head"><strong>工作台</strong><v-btn icon="mdi-close" variant="text" aria-label="关闭导航菜单" @click="navigation.close()"/></div>
  <nav aria-label="页面"><a href="#/apps" :aria-current="page==='apps'?'page':undefined" @click="navigation.close()"><v-icon icon="mdi-view-grid-outline"/>云应用</a><a href="#/keys" :aria-current="page==='keys'?'page':undefined" @click="navigation.close()"><v-icon icon="mdi-key-outline"/>密钥管理</a><a href="#/history" :aria-current="page==='history'?'page':undefined" @click="navigation.close()"><v-icon icon="mdi-history"/>历史记录</a><a href="#/magpie" :aria-current="page==='magpie'?'page':undefined" @click="navigation.close()"><v-icon icon="mdi-history"/>Magpie 更新历史</a></nav>
</dialog>
<main v-if="ready && !user && page!=='magpie'" class="login"><h1>登录工作台</h1><v-btn href="/auth/login" color="primary" size="large" block append-icon="mdi-arrow-right">使用 ZeroCat 登录</v-btn><v-btn href="/auth/github" variant="outlined" size="large" block prepend-icon="mdi-github" class="mt-3">使用 GitHub 登录</v-btn><v-btn href="#/magpie" variant="text" block class="mt-3">Magpie 更新历史</v-btn></main>
<main v-else-if="user || page==='magpie'" class="layout">
<Transition name="page" mode="out-in">
<MagpieHistory v-if="page==='magpie'" key="magpie"/>
<UpdateHistory v-else-if="page==='history'" :call="api" key="history"/>
<section v-else-if="page==='keys'" key="keys" class="workspace"><div class="heading"><h1>密钥管理</h1><v-btn color="primary" prepend-icon="mdi-plus" @click="add">添加密钥</v-btn></div>
<article v-if="keys.length"><div v-for="k in keys" :key="k.id" class="row"><v-icon icon="mdi-key-outline"/><strong class="app-name">{{k.label}}</strong><v-btn variant="text" @click="keyAction(k,'rename')">重命名</v-btn><v-btn variant="text" @click="keyAction(k,'remove')">移除</v-btn></div></article><div v-else class="empty">暂无雨云密钥</div></section>
<section v-else key="apps" class="workspace apps-page">
<div class="heading"><h1>云应用</h1><div v-if="keys.length" class="app-tools"><v-text-field v-model="query" prepend-inner-icon="mdi-magnify" label="搜索项目或应用" density="compact" hide-details clearable @click:clear="query=''"/><v-btn icon="mdi-refresh" variant="text" aria-label="刷新所有项目" :loading="busy" @click="load"/></div></div>
<div v-if="!keys.length" class="empty"><v-icon icon="mdi-key-outline" size="38"/><h2>连接雨云账户</h2><v-btn color="primary" href="#/keys">管理密钥</v-btn></div>
<div v-else class="project-layout" :class="{'has-index':projects.length>1}">
<aside v-if="projects.length>1" class="project-index" aria-label="筛选项目"><v-list bg-color="transparent" density="comfortable" nav><v-list-item title="全部项目" prepend-icon="mdi-view-grid-outline" :active="!projectFilter" @click="projectFilter=''"/><v-list-item v-for="p in projects" :key="projectKey(p)" :title="p.name" :subtitle="p.keyLabel" prepend-icon="mdi-folder-outline" :active="projectFilter===projectKey(p)" @click="projectFilter=projectKey(p)"/></v-list></aside>
<div class="project-results"><v-btn v-if="projectFilter" class="reset-project" variant="text" prepend-icon="mdi-close" @click="projectFilter=''">清除项目筛选</v-btn><v-progress-linear v-if="busy" indeterminate color="primary"/><div v-for="msg in failures" :key="msg" role="status">{{msg}}</div><div v-if="!busy&&!visible.length&&!failures.length" class="empty">{{query?'没有匹配的应用':'暂无云应用项目'}}</div>
<article v-for="p in visible" :key="`${p.keyId}-${p.id}`"><div class="project"><h2>{{p.name}}</h2><small>{{p.keyLabel}} · {{p.region}}</small></div><div v-if="!p.apps.length" class="row">项目中暂无应用</div><div v-for="a in p.apps" :key="a.id" class="row instance-row"><v-icon icon="mdi-cube-outline"/><div class="app-name"><strong>{{a.name}}</strong><small>{{a.version}} · #{{a.id}}</small><small v-if="a.rule?.status">{{a.rule.status}}</small><small v-if="a.updateResult" role="status">{{a.updateResult}}</small></div><div class="instance-actions"><v-btn variant="outlined" :loading="a.updating" @click="updateNow(p,a)">立即更新</v-btn><v-btn variant="tonal" :color="a.rule?'primary':undefined" append-icon="mdi-chevron-right" @click="edit(p,a)">{{a.rule?.mode==='live'?'实时更新':a.rule?.mode==='daily'?`每天 ${a.rule.time}`:'设置更新'}}</v-btn></div></div></article></div></div></section>
</Transition></main>
<v-dialog :model-value="!!dialog" max-width="440" :persistent="saving" @update:model-value="v=>{if(!v){dialog='';token=''}}"><v-card rounded="xl" class="pa-4"><v-card-title>{{dialog==='key'?'添加雨云密钥':dialog==='rename'?'重命名密钥':dialog==='remove'?'移除密钥':active?.app.name}}</v-card-title><v-form @submit.prevent="submit"><v-card-text v-if="dialog==='key'"><v-text-field v-model="token" label="雨云 API 密钥" type="password" autocomplete="off" required/>
<a href="https://app.rainyun.com/account/settings/api-key" target="_blank" rel="noopener noreferrer" class="text-body-2 text-primary">前往雨云获取 API 密钥</a>
</v-card-text><v-card-text v-else-if="dialog==='rename'"><v-text-field v-model="label" label="密钥名称" maxlength="64" required/></v-card-text><v-card-text v-else-if="dialog==='remove'">移除「{{current?.label}}」及其更新规则？</v-card-text><v-card-text v-else-if="active"><v-radio-group v-model="mode" label="更新方式"><v-radio label="关闭" value="off"/><v-radio label="定时更新" value="daily"/><v-radio v-if="active.app.realtime" label="Magpie 发版后立即更新" value="live"/></v-radio-group><template v-if="mode==='daily'"><v-text-field type="time" label="每日更新时间" v-model="time" required/><v-autocomplete label="时区" v-model="zone" :items="zones" required/></template><AppWebhook v-if="dialog==='rule'" :key="`${active.keyId}/${active.app.id}`" :instance="active" :call="api"/><p v-if="mode==='live'" class="text-body-2 mt-3">如果已经配置webhook，建议将更新模式设为关闭</p></v-card-text><v-card-actions><v-spacer/><v-btn :disabled="saving" @click="dialog='';token=''">取消</v-btn><v-btn type="submit" variant="flat" color="primary" :loading="saving">{{dialog==='remove'?'移除':'保存'}}</v-btn></v-card-actions></v-form></v-card></v-dialog>
<v-snackbar :model-value="!!error" :timeout="8000" @update:model-value="error=''">{{error}}<template #actions><v-btn @click="error=''">关闭</v-btn></template></v-snackbar></v-app></template>
<style src="./console.css"></style>
