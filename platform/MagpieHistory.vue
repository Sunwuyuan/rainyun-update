<script setup>
import {onMounted,ref} from 'vue';
const releases=ref([]),busy=ref(true),error=ref('');
async function load(){
  busy.value=true;error.value='';
  try {
    const response=await fetch('/api/magpie/history');
    if(!response.ok) throw Error();
    releases.value=await response.json();
  } catch {error.value='暂时无法读取版本记录';}
  finally {busy.value=false;}
}
onMounted(load);
</script>
<template>
  <section class="workspace"><div class="heading"><h1>Magpie 更新历史</h1><v-btn href="https://app.rainyun.com/apps/rca/store/8197/wuyuan_" target="_blank" rel="noopener noreferrer" color="primary" append-icon="mdi-open-in-new">去雨云安装</v-btn></div>
    <v-progress-linear v-if="busy" indeterminate/>
    <div v-else-if="error" role="status">{{error}} <v-btn variant="text" @click="load">重试</v-btn></div>
    <p v-else-if="!releases.length">暂无已发布版本</p>
    <article v-for="r in releases" :key="r.id"><div class="project"><h2>{{r.version}}</h2><small v-if="r.publishedAt">上游发布于 {{new Date(r.publishedAt).toLocaleString('zh-CN')}}</small></div>
      <div class="release-notes"><ul v-if="r.notes.length"><li v-for="(note,i) in r.notes" :key="i">{{note}}</li></ul><a :href="`https://github.com/yetone/magpie/releases/tag/v${r.version}`" target="_blank" rel="noopener noreferrer">上游发布说明</a></div>
    </article>
  </section>
</template>
<style scoped>.release-notes{padding:16px;line-height:1.7}.release-notes ul{padding-left:20px;margin-bottom:8px}.release-notes a{color:inherit;font-size:14px}</style>
