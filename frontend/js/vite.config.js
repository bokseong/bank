import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
const root=fileURLToPath(new URL('..',import.meta.url));
const pages=['index','wallet','payment','history','settings','booth','admin','points','topup','deposit','about','download'];
const appBase='/bank/';
const pwaHead={
  name:'pwa-head',
  transformIndexHtml(html){
    const cleaned=html
      .replace(/<meta name="theme-color"[^>]*\/?\s*>/gi,'')
      .replace(/<link rel="manifest"[^>]*\/?\s*>/gi,'');
    return cleaned.replace('</head>',`<meta name="theme-color" content="#1769c2"/><meta name="apple-mobile-web-app-capable" content="yes"/><meta name="apple-mobile-web-app-status-bar-style" content="default"/><meta name="apple-mobile-web-app-title" content="축제은행"/><link rel="manifest" href="${appBase}manifest.webmanifest"/><link rel="icon" href="${appBase}icons/app-icon-192.png" type="image/png"/><link rel="apple-touch-icon" href="${appBase}icons/app-icon-180.png"/></head>`);
  },
};
// `npm run dev:mock`: 로그인 없이 가짜 데이터로 화면을 띄운다(frontend/js/dev-mock/README.md). 개발 서버에서만 쓰이고 배포 빌드에는 들어가지 않는다.
const mockDir=fileURLToPath(new URL('./dev-mock/',import.meta.url));
const firebaseModule=fileURLToPath(new URL('./firebase',import.meta.url));
const mockTargets={'firebase/auth':'auth.js','firebase/firestore':'firestore.js','firebase/functions':'functions.js','firebase/database':'database.js'};
const devMock={
  name:'dev-mock',
  enforce:'pre',
  apply:(_config,{command,mode})=>command==='serve'&&mode==='mock',
  resolveId(source,importer){
    if(importer?.startsWith(mockDir))return null;
    if(mockTargets[source])return mockDir+mockTargets[source];
    if(importer&&source.startsWith('.')&&resolve(dirname(importer),source)===firebaseModule)return mockDir+'firebase.js';
    return null;
  },
};
export default defineConfig({root,base:appBase,plugins:[react(),pwaHead,devMock],server:{host:true,allowedHosts:['.app.github.dev']},build:{outDir:'../dist',emptyOutDir:true,rollupOptions:{input:Object.fromEntries(pages.map(name=>[name,resolve(root,`${name}.html`)])),output:{manualChunks:{react:['react','react-dom'],zxing:['@zxing/browser'],'firebase-core':['firebase/app'],'firebase-auth':['firebase/auth'],'firebase-firestore':['firebase/firestore'],'firebase-functions':['firebase/functions'],'firebase-database':['firebase/database'],'firebase-app-check':['firebase/app-check'],'firebase-analytics':['firebase/analytics']}}}},test:{environment:'node',include:['js/**/*.test.js']}});
