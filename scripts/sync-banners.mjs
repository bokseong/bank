// Only executed on main. Job credentials never enter the Pages artifact.
import {createHash} from 'node:crypto';
import {appendFile,mkdir,writeFile} from 'node:fs/promises';

const endpoint='https://asia-northeast3-hs-bokseong.cloudfunctions.net/bannerPublication';
const mode=process.argv[2];
if(process.env.GITHUB_REF!=='refs/heads/main' || !['check','build','publish'].includes(mode)) throw Error('Expected a main Pages job');
// The first push deploys this endpoint and the client together. Wait for
// creation before obtaining the short-lived token. Never publish a partial site.
if(mode==='build' && process.env.GITHUB_EVENT_NAME==='push') {
  for(let attempt=0;attempt<24;attempt++) {
    const probe=await fetch(endpoint,{method:'HEAD',redirect:'error',signal:AbortSignal.timeout(10000)});
    if(probe.status!==404) break;
    console.log('Waiting for bannerPublication deployment');
    await new Promise(resolve=>setTimeout(resolve,20000));
  }
}
const url=new URL(process.env.ACTIONS_ID_TOKEN_REQUEST_URL);
url.searchParams.set('audience','bokseong-bank-pages');
const auth=await fetch(url,{headers:{Authorization:'Bearer '+process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN}});
if(!auth.ok) throw Error('Failed to obtain GitHub identity');
const {value}=await auth.json();
async function call(action,args={}) {
  const response=await fetch(endpoint,{method:'POST',redirect:'error',signal:AbortSignal.timeout(20000),
    headers:{'Content-Type':'application/json','X-Pages-Identity':value},body:JSON.stringify({action,...args})});
  if(!response.ok) throw Error('Pages banner '+action+' returned '+response.status);
  return response;
}

if(mode==='publish') {
  await call('published',{version:Number(process.env.BANNER_VERSION)});
} else {
  const {dirty,hashes,version}=await (await call('manifest')).json();
  if(!Number.isSafeInteger(version) || !Array.isArray(hashes) || hashes.length>40) throw Error('Invalid manifest');
  await appendFile(process.env.GITHUB_OUTPUT,'dirty='+Boolean(dirty)+'\nversion='+version+'\n');
  if(mode==='build') {
    const folder='dist/posters/managed/';
    await mkdir(folder,{recursive:true});
    for(const hash of hashes) {
      if(!/^[a-f0-9]{64}$/.test(hash)) throw Error('Invalid image name');
      const jpeg=Buffer.from(await (await call('image',{hash})).arrayBuffer());
      if(jpeg.length>525000 || jpeg.readUInt16BE(0)!==0xffd8 || jpeg.readUInt16BE(jpeg.length-2)!==0xffd9 ||
         createHash('sha256').update(jpeg).digest('hex')!==hash) throw Error('Invalid banner image');
      await writeFile(folder+hash+'.jpg',jpeg,{flag:'wx'});
    }
    console.log('Verified '+hashes.length+' banner images at revision '+version);
  }
}
