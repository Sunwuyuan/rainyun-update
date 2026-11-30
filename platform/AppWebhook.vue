<script setup>
import {ref,onMounted} from 'vue';
const props=defineProps({instance:Object,call:Function});
const link=ref(''),busy=ref(false),message=ref('');
async function change(method){
  busy.value=true;message.value='';
  const {keyId,project,app}=props.instance;
  try {
    const result=await props.call(`keys/${keyId}/hooks/${app.id}`,method,method==='GET'?undefined:{project});
    link.value=result?.url||'';app.webhook=result?.enabled??Boolean(link.value);
    if(method==='GET' && app.webhook && !link.value) message.value='旧链接下次触发后可查看，也可现在轮换。';
  } catch(e){message.value=e.message;}
  finally{busy.value=false;}
}
onMounted(()=>{if(props.instance.app.webhook) change('GET');});
const updating=ref(false),result=ref('');
async function updateNow(){
  const {keyId,project,app}=props.instance;
  updating.value=true;result.value='';
  try {
    const response=await props.call(`keys/${keyId}/update/${app.id}`,'POST',{project});
    result.value=response.status==='submitted'?`已提交升级至 ${response.version}`:`当前已是最新版本 ${response.version}`;
  } catch(e){result.value=e.message;}
  finally{updating.value=false;}
}
async function copy(){
  try {await navigator.clipboard.writeText(link.value);message.value='已复制链接';}
  catch {message.value='请选中链接并复制';}
}
</script>
<template>
  <v-divider class="mb-4"/>
  <v-btn type="button" variant="tonal" :loading="updating" @click="updateNow">立即更新</v-btn>
  <p v-if="result" role="status">{{result}}</p>
  <v-divider class="my-4"/>
  <h3 class="text-subtitle-1">Webhook 更新</h3>
  <p class="text-body-2 mb-2">访问链接即可为此实例检查并提交更新。</p>
  <v-btn size="small" variant="tonal" :disabled="busy" @click="change('POST')">{{instance.app.webhook?'轮换链接':'创建 Webhook'}}</v-btn>
  <v-btn v-if="instance.app.webhook" size="small" variant="text" :disabled="busy" @click="change('DELETE')">停用</v-btn>
  <v-text-field v-if="link" class="mt-3" :model-value="link" readonly label="Webhook 链接" density="compact" hide-details @focus="$event.target.select()"/>
  <v-btn v-if="link" size="small" variant="text" @click="copy">复制链接</v-btn>
  <small v-if="message" role="status">{{message}}</small>
</template>
