import {createHash,createPublicKey,verify} from 'node:crypto';
import {onCall,onRequest,HttpsError} from 'firebase-functions/v2/https';
import {getFirestore,FieldValue} from 'firebase-admin/firestore';
import {readProfile} from './profile-path.js';
import {requireOperatorProof} from './operator-auth.js';
import {normalizeRole} from './bank-roles.js';

const region='asia-northeast3';
const root=db=>db.doc('info/banners');
const hashOf=bytes=>createHash('sha256').update(bytes).digest('hex');
const invalid=message=>{throw new HttpsError('invalid-argument',message);};
const isHash=value=>typeof value==='string' && /^[a-f0-9]{64}$/.test(value);
const isDate=value=>value===null || (Number.isSafeInteger(value) && value>=0 && value<4102444800000);

function decodeUpload(value) {
  if(typeof value!=='string' || value.length>700000) invalid('이미지가 너무 큽니다.');
  const data=Buffer.from(value,'base64');
  if(data.length<128 || data.toString('base64')!==value || data.readUInt16BE()!==0xffd8 ||
      data[2]!==255 || data.readUInt16BE(data.length-2)!==0xffd9) invalid('JPEG 이미지를 확인하세요.');
  // Walk the JPEG segments to the first scan. Do not accept a file with
  // just a JPEG prefix/suffix or a frame larger than the upload canvas.
  let frame=false;
  for(let at=2;at+4<data.length && data[at]===255;) {
    const marker=data[at+1], size=data.readUInt16BE(at+2);
    if(size<2 || at+2+size>=data.length-2) break;
    if(marker===0xc0 || marker===0xc2) {
      if(size<8) break;
      const height=data.readUInt16BE(at+5),width=data.readUInt16BE(at+7);
      if(!height || !width || Math.max(height,width)>1440) break;
      frame=true;
    }
    if(marker===0xda && frame) return data;
    at+=size+2;
  }
  invalid('이미지 형식이나 해상도를 확인하세요.');
}

export function publicBanners(items,live,now) {
  const ready=items.filter(b=>b.published && live.includes(b.hash));
  const times=ready.flatMap(b=>[b.start,b.end]).filter(t=>t>now);
  return {serverNow:now,nextChange:times.length?Math.min(...times):null,
    items:ready.filter(b=>(b.start==null || b.start<=now) && (b.end==null || now<b.end))
      .map(b=>({id:b.id,alt:b.alt,image:'posters/managed/'+b.hash+'.jpg',end:b.end,
        href:b.boothId?'festival/?booth='+encodeURIComponent(b.boothId):''}))};
}

export const festivalBanners=onCall({region,enforceAppCheck:true},async ({auth,data={}})=>{
  const db=getFirestore(), meta=root(db), collection=meta.collection('items');
  const action=data?.action;
  return db.runTransaction(async tx=>{
    if(action!=='list') {
      if(!auth?.uid) throw new HttpsError('unauthenticated','로그인하세요.');
      const user=(await readProfile(db,auth.uid,tx)).data();
      await requireOperatorProof(db,user,auth,tx);
      if(user?.status!=='active' || user.withdrawalId || normalizeRole(user.role)!=='admin1')
        throw new HttpsError('permission-denied','1급 관리자만 배너를 관리할 수 있습니다.');
    }
    const state=await tx.get(meta), live=state.get('live') || [];
    const rows=await tx.get(collection.orderBy('order'));
    const items=rows.docs.map(d=>({...d.data(),id:d.id}));
    const version=state.get('version') || 0;
    if(action==='list') return {initialized:!!version,...publicBanners(items,live,Date.now())};
    if(action==='manage') return {version,pending:!!state.get('dirty'),items:items.map(b=>({
      id:b.id,alt:b.alt,boothId:b.boothId,start:b.start,end:b.end,published:b.published,
      image:live.includes(b.hash)?'posters/managed/'+b.hash+'.jpg':''
    }))};
    if(data.version!==version) throw new HttpsError('aborted','다른 변경이 있습니다. 목록을 새로고침하세요.');
    const index=items.findIndex(b=>b.id===data.id), old=items[index];
    if(!old && (action!=='save' || data.id)) invalid('배너를 확인하세요.');
    let next=state.get('next') || 1, dirty=!!state.get('dirty');
    const audit={updatedAt:FieldValue.serverTimestamp(),updatedBy:auth.uid};
    if(action==='move') {
      const other=items[index+data.direction];
      if(![-1,1].includes(data.direction) || !other) invalid('이동할 위치를 확인하세요.');
      tx.update(collection.doc(old.id),{order:other.order,...audit});
      tx.update(collection.doc(other.id),{order:old.order,...audit});
    } else if(action==='delete') {
      tx.delete(collection.doc(old.id));
      if(!items.some(b=>b.id!==old.id && b.hash===old.hash)) {
        tx.delete(meta.collection('uploads').doc(old.hash));
        dirty=true;
      }
    } else if(action==='save') {
      if(!old && items.length>=40) invalid('배너는 최대 40개까지 등록할 수 있습니다.');
      const {boothId,start,end,published}=data;
      const alt=typeof data.alt==='string'?data.alt.trim():'';
      if(!alt || alt.length>100 || typeof published!=='boolean' || !isDate(start) || !isDate(end) ||
          (start!=null && end!=null && start>=end)) invalid('배너 설명과 노출 기간을 확인하세요.');
      if(typeof boothId!=='string' || (boothId && (!/^[\w-]{1,128}$/.test(boothId) ||
          !(await tx.get(db.collection('info/booths/items').doc(boothId))).exists))) invalid('연결할 부스를 확인하세요.');
      const bytes=data.jpeg?decodeUpload(data.jpeg):null;
      const hash=bytes?hashOf(bytes):old?.hash;
      if(!isHash(hash)) invalid('배너 이미지를 선택하세요.');
      if(bytes && old?.hash!==hash) {
        tx.set(meta.collection('uploads').doc(hash),{bytes});
        if(old && !items.some(b=>b.id!==old.id && b.hash===old.hash)) tx.delete(meta.collection('uploads').doc(old.hash));
        dirty=true;
      }
      const id=old?.id || 'banner-'+String(next++).padStart(3,'0');
      tx.set(collection.doc(id),{alt,boothId,start,end,published,hash,order:old?.order ?? next-1,...audit});
    } else invalid('지원하지 않는 요청입니다.');
    tx.set(meta,{next,version:version+1,dirty,...audit},{merge:true});
    return {version:version+1,dirty};
  });
});

// No GitHub credentials in Firebase. Only the main Pages job can retrieve
// image bytes and acknowledge the exact revision deployed by that job.
const issuer='https://token.actions.githubusercontent.com';
let cache;
export function trustedJob(claims,now) {
  return claims.iss===issuer && claims.aud==='bokseong-bank-pages' &&
    String(claims.repository_id)==='1446561706' && claims.repository==='bokseong/bank' &&
    claims.ref==='refs/heads/main' &&
    claims.workflow_ref==='bokseong/bank/.github/workflows/deploy-pages.yml@refs/heads/main' &&
    ['push','schedule','workflow_dispatch'].includes(claims.event_name) &&
    Number.isFinite(claims.exp) && claims.exp>now && claims.nbf<=now+10 && claims.iat<=now+10;
}
async function authorized(token) {
  const parts=token.split('.');
  if(parts.length!==3) return false;
  const decode=part=>JSON.parse(Buffer.from(part,'base64url').toString());
  const {alg,kid}=decode(parts[0]);
  if(alg!=='RS256' || !kid || !trustedJob(decode(parts[1]),Date.now()/1000)) return false;
  if(!cache || cache.until<Date.now()) {
    const res=await fetch(issuer+'/.well-known/jwks',{signal:AbortSignal.timeout(6000)});
    if(!res.ok) throw Error('GitHub keys unavailable');
    cache={keys:(await res.json()).keys,until:Date.now()+300000};
  }
  const jwk=cache.keys.find(j=>j.kid===kid && j.kty==='RSA');
  return !!jwk && verify('RSA-SHA256',Buffer.from(parts[0]+'.'+parts[1]),
    createPublicKey({key:jwk,format:'jwk'}),Buffer.from(parts[2],'base64url'));
}
export const bannerPublication=onRequest({region,maxInstances:3},async (req,res)=>{
  res.set('Cache-Control','no-store');
  if(req.method!=='POST' || !await authorized(req.get('x-pages-identity') || '').catch(()=>false))
    return res.sendStatus(403);
  const db=getFirestore(),meta=root(db),{action,hash,version}=req.body || {};
  if(action==='image' && isHash(hash)) {
    const file=await meta.collection('uploads').doc(hash).get();
    if(!file.exists) return res.sendStatus(404);
    return res.type('image/jpeg').send(file.get('bytes'));
  }
  if(!['manifest','published'].includes(action)) return res.sendStatus(400);
  const result=await db.runTransaction(async tx=>{
    const state=await tx.get(meta),current=state.get('version') || 0;
    if(!current) return {version:0,dirty:false,hashes:[]};
    if(action==='published' && current!==version) return {conflict:true};
    const rows=await tx.get(meta.collection('items'));
    const hashes=[...new Set(rows.docs.map(d=>d.get('hash')))];
    if(!hashes.every(isHash)) throw Error('Invalid image hash');
    if(action==='published' && state.get('dirty')) tx.update(meta,{dirty:false,live:hashes});
    return {version:current,dirty:!!state.get('dirty'),hashes};
  });
  return res.status(result.conflict?409:200).json(result);
});
