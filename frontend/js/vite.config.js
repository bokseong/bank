import { defineConfig, normalizePath } from 'vite';
import react from '@vitejs/plugin-react';
import { passwordWorker } from './password-defense/build.js';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { cpSync, existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
const root=fileURLToPath(new URL('..',import.meta.url));
const pages=['index','account-action','suspended','signup','bingo','bingo-officer','donation-qr','wallet','booth-management','reservations','payment','history','settings','booth','admin','points','topup','deposit','about','contact','download'];
const appBase='/bank/';
// Let the browser fetch only the requested route while authentication runs.
// Preloading does not evaluate the module or mount a protected screen.
const routeModules = new Map(Object.entries({
  'topup.html':'TopUp', 'payment.html':'Pay', 'history.html':'HistoryList',
  'settings.html':'Settings', 'reservations.html':'ReservationLookup',
  'admin.html':'Admin', 'deposit.html':'DepositReview', 'points.html':'PointControl',
  'booth-management.html':'BoothManager', 'booth.html':'BoothManager',
  'about.html':'About', 'contact.html':'Contact', 'download.html':'Download', 'signup.html':'Signup',
}));
function preloadRoute(html, name, bundle, base) {
  const target = routeModules.get(name);
  if (!target) return html;
  const chunk = Object.values(bundle).find(item => item.type === 'chunk' && item.name === target);
  if (!chunk) return html; // A shared module may already be in the entry bundle.
  const links = [`<link rel="modulepreload" crossorigin href="${base}${chunk.fileName}">`];
  for (const css of chunk.viteMetadata?.importedCss ?? []) {
    links.push(`<link rel="preload" as="style" crossorigin href="${base}${css}">`);
  }
  return html.replace('</head>', links.join('') + '</head>');
}
// GitHub Pages also serves the unbundled festival and reservation pages.
// Add the same policy to every generated HTML file, before any resource tags.
const securityHead = {
  name: 'pages-security',
  apply: 'build',
  writeBundle({dir}, bundle) {
    const policy = [
      "default-src 'self'",
      "base-uri 'self'",
      "object-src 'none'",
      "form-action 'self'",
      "script-src 'self' https://www.gstatic.com/firebasejs/ https://www.gstatic.com/recaptcha/ https://www.google.com/recaptcha/ https://apis.google.com https://www.googletagmanager.com",
      "script-src-attr 'none'",
      "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
      "img-src 'self' data: blob: https:",
      "font-src 'self' data: https://fonts.gstatic.com",
      "connect-src 'self' https://*.googleapis.com https://www.google.com/recaptcha/ https://www.gstatic.com https://*.google-analytics.com https://*.analytics.google.com https://www.googletagmanager.com https://hs-bokseong.firebaseapp.com https://asia-northeast3-hs-bokseong.cloudfunctions.net",
      "frame-src 'self' https://hs-bokseong.firebaseapp.com https://www.google.com/recaptcha/ https://recaptcha.google.com/recaptcha/ https://accounts.google.com https://apis.google.com",
      "worker-src 'self' blob:",
      "media-src 'self' blob:",
    ].join('; ');
    const version=(process.env.GITHUB_SHA||'').match(/^[a-f0-9]{40}$/)?.[0] || String(Date.now());
    writeFileSync(resolve(dir,'version.json'),JSON.stringify({version}));
    const portrait = `<link rel="stylesheet" href="${appBase}portrait.css"><script defer src="${appBase}portrait.js?v=${version}"></script>`;
    const tags = `<meta http-equiv="Content-Security-Policy" content="${policy}"><meta name="referrer" content="strict-origin-when-cross-origin">${portrait}<link rel="stylesheet" href="${appBase}update-notice.css"><script defer src="${appBase}update-notice.js" data-release="${version}"></script>`;
    for (const name of readdirSync(dir, {recursive:true}).filter(file=>file.endsWith('.html'))) {
      const path = resolve(dir, name);
      const html = preloadRoute(readFileSync(path, 'utf8'), name, bundle, appBase);
      if (!/<head>/i.test(html) || /<script\b(?![^>]*\bsrc\s*=)[^>]*>/i.test(html)) {
        throw new Error(`Check security policy and inline scripts in ${name}`);
      }
      const manifest = /<link\b[^>]*rel=["']manifest["']/i.test(html) ? '' : `<link rel="manifest" href="${appBase}manifest.webmanifest">`;
      writeFileSync(path, html.replace(/<head>(\s*<meta charset=[^>]+>)?/i, head=>head+tags+manifest+
        '<link rel="preconnect" href="https://firestore.googleapis.com" crossorigin>'+
        '<link rel="preconnect" href="https://asia-northeast3-hs-bokseong.cloudfunctions.net" crossorigin>'+
        '<link rel="preconnect" href="https://firebaseappcheck.googleapis.com" crossorigin>'));
    }
  },
};
const pwaHead={
  name:'pwa-head',
  transformIndexHtml(html){
    const cleaned=html
      .replace(/<meta name="theme-color"[^>]*\/?\s*>/gi,'')
      .replace(/<link rel="manifest"[^>]*\/?\s*>/gi,'');
    return cleaned.replace('</head>',`<meta name="theme-color" content="#1f63d6"/><meta name="mobile-web-app-capable" content="yes"/><meta name="apple-mobile-web-app-capable" content="yes"/><meta name="apple-mobile-web-app-status-bar-style" content="default"/><meta name="apple-mobile-web-app-title" content="복성페이"/><link rel="manifest" href="${appBase}manifest.webmanifest"/><link rel="icon" href="${appBase}icons/app-icon-192.png" type="image/png"/><link rel="apple-touch-icon" href="${appBase}icons/app-icon-180.png"/></head>`);
  },
};
// `npm run dev:mock`: 로그인 없이 가짜 데이터로 화면을 띄운다(frontend/js/dev-mock/README.md). 개발 서버에서만 쓰이고 배포 빌드에는 들어가지 않는다.
// Keep direct and relative mock imports on one Firestore listener registry on Windows.
const mockDir=normalizePath(fileURLToPath(new URL('./dev-mock/',import.meta.url)));
const firebaseModule=fileURLToPath(new URL('./firebase',import.meta.url));
const mockTargets={'firebase/auth':'auth.js','firebase/firestore':'firestore.js','firebase/functions':'functions.js'};
// 개발 서버는 `/bank/festival/`처럼 '/'로 끝나는 주소를 은행 index.html로 돌려보낸다. 실제 사이트처럼 public 폴더의 index.html을 열도록 바꾼다.
const publicDir=fileURLToPath(new URL('../public/',import.meta.url));
const publicFolderIndex={
  name:'public-folder-index',
  apply:'serve',
  configureServer(server){
    server.middlewares.use((req,_res,next)=>{
      const [path,query='']=(req.url||'').split('?');
      if(path.startsWith(appBase)){
        const folder=path.slice(appBase.length).replace(/\/?$/,'/');
        if(folder!=='/'&&!folder.includes('..')&&existsSync(publicDir+folder+'index.html')){
          if(!path.endsWith('/')){_res.statusCode=302;_res.setHeader('Location',path+'/'+(query?'?'+query:''));return _res.end();}
          req.url=path+'index.html'+(query?'?'+query:'');
        }
      }
      next();
    });
  },
};
function mockImportMap(base){
  const sdk='https://www.gstatic.com/firebasejs/13.2.0/';
  const local=`${base}js/dev-mock/public/`;
  const names=['firebase-app','firebase-app-check','firebase-functions','firebase-auth','firebase-firestore','firebase-messaging'];
  return `<script type="importmap">${JSON.stringify({imports:Object.fromEntries(names.map(name=>[`${sdk}${name}.js`,`${local}${name}.js`]))})}</script><script type="module" src="${local}badge.js"></script>`;
}
// `npm run build:preview`: 미리보기 모드를 로그인 없이 볼 수 있는 정적 사이트(/bank/preview/)로 만든다.
// 가짜 Firebase 모듈을 복사하고, 빌드 없이 쓰는 예약·부스 지도 화면에 import map을 넣는다.
const previewBase=appBase+'preview/';
const previewStatic={
  name:'preview-static',
  apply:(_config,{command,mode})=>command==='build'&&mode==='preview',
  writeBundle({dir}, bundle){
    cpSync(mockDir+'public/',resolve(dir,'js/dev-mock/public/'),{recursive:true});
    cpSync(mockDir+'booth.js',resolve(dir,'js/dev-mock/booth.js'));
    for(const name of readdirSync(dir,{recursive:true}).filter(file=>file.endsWith('.html'))){
      const path=resolve(dir,name);
      let html=preloadRoute(readFileSync(path,'utf8'), name, bundle, previewBase);
      if(/^(reservation|festival|guide)[\\/][\w-]+\.html$/.test(name))html=html.replace(/<head>/i,`<head>${mockImportMap(previewBase)}`);
      writeFileSync(path,html.replace(/<head>/i,`<head><meta name="robots" content="noindex"><link rel="stylesheet" href="${previewBase}portrait.css"><script defer src="${previewBase}portrait.js"></script>`));
    }
  },
};
const devMock={
  name:'dev-mock',
  enforce:'pre',
  apply:(_config,{command,mode})=>(command==='serve'&&mode==='mock')||(command==='build'&&mode==='preview'),
  resolveId(source,importer){
    if(importer?.startsWith(mockDir))return null;
    if(mockTargets[source])return mockDir+mockTargets[source];
    if(importer&&source.startsWith('.')&&resolve(dirname(importer),source)===firebaseModule)return mockDir+'firebase.js';
    return null;
  },
  // 빌드 없이 쓰는 예약·부스 지도 화면은 Firebase를 gstatic 주소에서 직접 불러온다.
  // 미리보기에서는 HTML에 import map을 넣어 그 주소를 dev-mock/public/의 가짜 모듈로 바꾼다.
  configureServer(server){
    const importMap=mockImportMap(appBase);
    server.middlewares.use((req,res,next)=>{
      const path=(req.url||'').split('?')[0];
      const page=path.startsWith(appBase)?path.slice(appBase.length).replace(/\/$/,'/index.html'):'';
      const file=/^(reservation|festival|guide)\/[\w-]+\.html$/.test(page)&&publicDir+page;
      if(!file||!existsSync(file))return next();
      res.setHeader('Content-Type','text/html; charset=utf-8');
      res.setHeader('Cache-Control','no-store');
      res.end(readFileSync(file,'utf8').replace(/<head>/i,`<head>${importMap}`));
    });
  },
};
export default defineConfig(({mode})=>({root,base:mode==='preview'?previewBase:appBase,plugins:[passwordWorker,publicFolderIndex,react(),pwaHead,devMock,previewStatic,...(mode==='preview'?[]:[securityHead])],server:{host:true,allowedHosts:['.app.github.dev']},build:{outDir:mode==='preview'?'../dist/preview':'../dist',emptyOutDir:true,rollupOptions:{input:Object.fromEntries(pages.map(name=>[name,resolve(root,`${name}.html`)])),output:{manualChunks:{react:['react','react-dom','react-dom/client'],zxing:['@zxing/browser'],'firebase-core':['firebase/app'],'firebase-auth':['firebase/auth'],'firebase-firestore':['firebase/firestore'],'firebase-functions':['firebase/functions'],'firebase-app-check':['firebase/app-check'],'firebase-analytics':['firebase/analytics']}}}},test:{environment:'node',include:['js/**/*.test.js']}}));
