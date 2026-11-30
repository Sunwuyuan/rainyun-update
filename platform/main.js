import {createApp} from 'vue';
import {createVuetify} from 'vuetify';
import * as components from 'vuetify/components';
import * as directives from 'vuetify/directives';
import 'vuetify/styles';
import '@mdi/font/css/materialdesignicons.css';
import App from './App.vue';
const vuetify=createVuetify({components,directives,theme:{
  defaultTheme:'system',
  themes:{
    light:{colors:{primary:'#30312c',background:'#fafaf8',surface:'#ffffff','on-surface':'#272824','on-background':'#272824'}},
    dark:{dark:true,colors:{primary:'#dedfd4',background:'#181917',surface:'#232421','on-surface':'#ecede7','on-background':'#ecede7'}}
  }
},defaults:{VBtn:{rounded:'pill',elevation:0},VTextField:{variant:'outlined'},VSelect:{variant:'outlined'}}});
createApp(App).use(vuetify).mount('#app');
