import {createApp} from 'vue';
import {createVuetify} from 'vuetify';
import * as components from 'vuetify/components';
import * as directives from 'vuetify/directives';
import 'vuetify/styles';
import '@mdi/font/css/materialdesignicons.css';
import App from './App.vue';
const vuetify=createVuetify({components,directives,theme:{defaultTheme:'console',themes:{console:{dark:false,colors:{primary:'#30312c',background:'#fafaf8',surface:'#ffffff'}}}},defaults:{VBtn:{rounded:'sm',elevation:0},VTextField:{variant:'outlined'},VSelect:{variant:'outlined'}}});
createApp(App).use(vuetify).mount('#app');
