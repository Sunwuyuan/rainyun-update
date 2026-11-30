<script setup>
import {onMounted,ref} from 'vue';
const props=defineProps({call:Function});
const entries=ref([]),busy=ref(false),more=ref(false),error=ref('');
const sources={manual:'手动更新',webhook:'Webhook',daily:'定时更新',live:'实时更新',migration:'迁移时的规则状态'};
async function load(append=false){
  busy.value=true;error.value='';
  try {
    const page=await props.call(append?`history?before=${entries.value.at(-1).id}`:'history');
    entries.value=append?[...entries.value,...page.entries]:page.entries;
    more.value=page.more;
  } catch(e){error.value=e.message;}
  finally{busy.value=false;}
}
onMounted(()=>load());
</script>
<template>
  <section class="workspace"><div class="heading"><h1>历史记录</h1><v-btn icon="mdi-refresh" aria-label="刷新历史记录" variant="text" :loading="busy" @click="load()"/></div>
    <p v-if="error" role="alert">{{error}}</p>
    <p v-if="!busy && !error && !entries.length" class="empty">暂无更新记录</p>
    <article v-if="entries.length"><div v-for="entry in entries" :key="entry.id" class="row"><div class="app-name"><strong>{{entry.message}}</strong><small>{{sources[entry.source]}} · 应用 #{{entry.app}} · {{new Date(entry.created_at).toLocaleString('zh-CN')}}</small></div></div></article>
    <v-btn v-if="more" variant="text" :disabled="busy" @click="load(true)">加载更多</v-btn>
  </section>
</template>
