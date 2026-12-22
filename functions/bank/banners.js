import {bannerPath} from './banner-path.js';
import {onRequest,HttpsError} from 'firebase-functions/v2/https';
import { onCall } from './verified-call.js';
import {getFirestore,FieldValue} from 'firebase-admin/firestore';
import {readProfile} from './profile-path.js';
import {checkSession} from './operator-auth.js';
import {normalizeRole} from './bank-roles.js';

const region='asia-northeast3';
const root=db=>db.doc('info/banners');
const invalid=message=>{throw new HttpsError('invalid-argument',message);};
const isDate=value=>value===null || (Number.isSafeInteger(value) && value>=0 && value<4102444800000);

export function publicBanners(items,now) {
  const ready=items.filter(b=>b.published===true && bannerPath(b.filename) && isDate(b.start) && isDate(b.end));
  const times=ready.flatMap(b=>[b.start,b.end]).filter(t=>t>now);
  return {serverNow:now,nextChange:times.length?Math.min(...times):null,
    items:ready.filter(b=>(b.start==null || b.start<=now) && (b.end==null || now<b.end))
      .map(b=>({id:b.id,alt:b.alt,image:bannerPath(b.filename),end:b.end,
        href:b.boothId?'festival/?booth='+encodeURIComponent(b.boothId):''}))};
}

// Only cache banner definitions. Check the revision for every call and
// recompute visibility with the current server time, including on cache hits.
let catalog;
export const festivalBanners=onCall({region,enforceAppCheck:true},async ({auth,data={}})=>{
  const db=getFirestore(), meta=root(db), collection=meta.collection('items');
  const action=data?.action;
  return db.runTransaction(async tx=>{
    if(action!=='list') {
      if(!auth?.uid) throw new HttpsError('unauthenticated','로그인하세요.');
      const user=(await readProfile(db,auth.uid,tx)).data();
      checkSession(user,auth);
      if(user?.status!=='active' || user.withdrawalId || user.systemMerchant || normalizeRole(user.role)!=='admin1')
        throw new HttpsError('permission-denied','1·2급 관리자만 배너를 관리할 수 있습니다.');
    }
    const state=await tx.get(meta);
    const version=state.get('version') || 0;
    if(action==='list' && catalog?.db===db && catalog.version===version && catalog.until>Date.now())
      return {initialized:!!version,...publicBanners(catalog.items,Date.now())};
    const rows=await tx.get(collection.orderBy('order'));
    const items=rows.docs.map(d=>({...d.data(),id:d.id}));
    if(action==='list') {
      catalog={db,version,items,until:Date.now()+5000};
      return {initialized:!!version,...publicBanners(items,Date.now())};
    }
    if(action==='manage') {
      const places=await tx.get(db.collection('info/booths/items').select('name','archived'));
      const booths=places.docs.filter(d=>!d.get("archived")).map(d=>({id:d.id,name:d.get('name') || d.id}));
      return {version,booths,items:items.map(b=>({
      id:b.id,alt:b.alt,boothId:b.boothId,start:b.start,end:b.end,published:b.published,
      filename:b.filename || '',image:bannerPath(b.filename)
    }))};
    }
    if(data.version!==version) throw new HttpsError('aborted','다른 변경이 있습니다. 목록을 새로고침하세요.');
    const index=items.findIndex(b=>b.id===data.id), old=items[index];
    if(!old && (action!=='save' || data.id)) invalid('배너를 확인하세요.');
    let next=state.get('next') || 1;
    const audit={updatedAt:FieldValue.serverTimestamp(),updatedBy:auth.uid};
    if(action==='move') {
      const other=items[index+data.direction];
      if(![-1,1].includes(data.direction) || !other) invalid('이동할 위치를 확인하세요.');
      tx.update(collection.doc(old.id),{order:other.order,...audit});
      tx.update(collection.doc(other.id),{order:old.order,...audit});
    } else if(action==='delete') {
      tx.delete(collection.doc(old.id));
    } else if(action==='save') {
      if(!old && items.length>=40) invalid('배너는 최대 40개까지 등록할 수 있습니다.');
      const {boothId,start,end,published}=data;
      const alt=typeof data.alt==='string'?data.alt.trim():'';
      if(!alt || alt.length>100 || typeof published!=='boolean' || !isDate(start) || !isDate(end) ||
          (start!=null && end!=null && start>=end)) invalid('배너 설명과 노출 기간을 확인하세요.');
      if(typeof boothId!=='string' || (boothId && !/^[\w-]{1,128}$/.test(boothId))) invalid('연결할 부스를 확인하세요.');
      if(boothId) {
        const target=await tx.get(db.collection('info/booths/items').doc(boothId));
        if(!target.exists || target.get('archived')) invalid('연결할 부스를 확인하세요.');
      }
      const filename=typeof data.filename==='string'?data.filename.trim():'';
      if(!bannerPath(filename)) invalid('GitHub에 올린 PNG, JPEG, WebP 파일명을 확인하세요.');
      const id=old?.id || 'banner-'+String(next++).padStart(3,'0');
      tx.set(collection.doc(id),{alt,boothId,start,end,published,filename,order:old?.order ?? next-1,...audit});
    } else invalid('지원하지 않는 요청입니다.');
    tx.set(meta,{next,version:version+1,...audit},{merge:true});
    return {version:version+1};
  });
});

// Retire without requiring a destructive function deletion during deployment.
export const bannerPublication=onRequest({region,maxInstances:1},(_req,res)=>res.sendStatus(410));
