<script setup>
import {ref,onMounted} from 'vue';
const props=defineProps({instance:Object,call:Function});
const link=ref(''),busy=ref(false),message=ref('');
async function change(method){
  busy.value=true;message.value='';
  const {keyId,project,app}=props.instance;
  try {
    const result=await props.call(`keys/${keyId}/hooks/${app.id}`,method,method==='GET'?undefined:{project});
    if(method==='POST' && app.webhook && app.magpie) message.value='链接已轮换，请重新一键配置 Magpie。';
    link.value=result?.url||'';app.webhook=result?.enabled??Boolean(link.value);
    if(method==='GET' && app.webhook && !link.value) message.value='旧链接下次触发后可查看，也可现在轮换。';
  } catch(e){message.value=e.message;}
  finally{busy.value=false;}
}
onMounted(()=>{if(props.instance.app.webhook) change('GET');});
async function configure(){
  const {keyId,project,app}=props.instance;
  busy.value=true;message.value='';
  try {
    const result=await props.call(`keys/${keyId}/hooks/${app.id}/configure`,'POST',{project});
    link.value=result.url;app.webhook=true;
    message.value=result.manual?'雨云未向此密钥开放容器详情接口（30093）。请复制下方链接，粘贴到 Magpie 设置 › 关于 › 高级 › 更新 Webhook，Token 留空。':result.restartRequested?'Webhook 已配置，雨云已受理应用重启。':'Webhook 已配置，当前无需重启。';
  } catch(e){const failure=e.message;await change('GET');message.value=failure;}
  finally{busy.value=false;}
}
async function copy(){
  try {await navigator.clipboard.writeText(link.value);message.value='已复制链接';}
  catch {message.value='请选中链接并复制';}
}
</script>
<template>
  <v-divider class="mb-4"/>
  <h3 class="text-subtitle-1">Webhook 更新</h3>
  <p class="text-body-2 mb-2">访问链接即可为此实例检查并提交更新。</p>
  <v-btn size="small" variant="tonal" :disabled="busy" @click="change('POST')">{{instance.app.webhook?'轮换链接':'创建 Webhook'}}</v-btn>
  <v-btn v-if="instance.app.magpie" size="small" variant="tonal" :disabled="busy" @click="configure">一键配置</v-btn>
  <v-btn v-if="instance.app.webhook" size="small" variant="text" :disabled="busy" @click="change('DELETE')">停用</v-btn>
  <v-text-field v-if="link" class="mt-3" :model-value="link" readonly label="Webhook 链接" density="compact" hide-details @focus="$event.target.select()"/>
  <v-btn v-if="link" size="small" variant="text" @click="copy">复制链接</v-btn>
  <small v-if="message" role="status">{{message}}</small>
</template>
