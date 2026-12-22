import {bannerPath} from './banner-path.js';
import {HttpsError} from 'firebase-functions/v2/https';
import { onCall } from './verified-call.js';
import {getFirestore,FieldValue} from 'firebase-admin/firestore';
import {readProfile} from './profile-path.js';
import {checkSession} from './operator-auth.js';
import {bannerStorage,encodeBanner} from './banner-storage.js';
import {boothStaffScope,normalizeRole} from './bank-roles.js';

const region='asia-northeast3';
const root=db=>db.doc('info/banners');
const invalid=message=>{throw new HttpsError('invalid-argument',message);};
const isDate=value=>value===null || (Number.isSafeInteger(value) && value>=0 && value<4102444800000);

export function publicBanners(items,now) {
  const ready=items.filter(b=>b.published===true && (b.object || bannerPath(b.filename)) && isDate(b.start) && isDate(b.end));
  const times=ready.flatMap(b=>[b.start,b.end]).filter(t=>t>now);
  return {serverNow:now,nextChange:times.length?Math.min(...times):null,
    items:ready.filter(b=>(b.start==null || b.start<=now) && (b.end==null || now<b.end))
      .map(b=>({id:b.id,alt:b.alt,object:b.object,image:bannerPath(b.filename),end:b.end,
        href:b.boothId?'festival/?booth='+encodeURIComponent(b.boothId):''}))};
}

// Only cache banner definitions. Check the revision for every call and
// recompute visibility with the current server time, including on cache hits.
let catalog;
async function authorize(db,auth,data,tx) {
  if(!auth?.uid) throw new HttpsError('unauthenticated','로그인하세요.');
  const user=(await readProfile(db,auth.uid,tx)).data();
  checkSession(user,auth);
  const denied=()=>{throw new HttpsError('permission-denied','배너 관리 권한이 없습니다.');};
  if(user?.status!=='active' || user.withdrawalId || user.systemMerchant) denied();
  if(['submit','mine'].includes(data.action)){
    if(normalizeRole(user.role)!=='booth_rep' || typeof data.boothId!=='string' || !/^[\w-]{1,128}$/.test(data.boothId||'')) denied();
    const ref=db.collection('info/booths/items').doc(data.boothId);
    const booth=(await (tx?tx.get(ref):ref.get())).data();
    if(!booth || booth.archived || boothStaffScope(user,auth,booth,data.boothId)!=='manager') denied();
  } else if(normalizeRole(user.role)!=='admin1') denied();
}

export async function handleBanners({auth,data={}},files=bannerStorage) {
  const db=getFirestore(), meta=root(db), collection=meta.collection('items'), pending=meta.collection('submissions');
  const action=data?.action;
  const upload=action==='submit' || (action==='save' && data.imageData!=null);
  let object;
  if(upload){
    await authorize(db,auth,data);
    if(typeof data.alt!=='string' || !data.alt.trim() || data.alt.length>100) invalid('배너 설명을 확인하세요.');
    if(action==='submit' && (await pending.doc(data.boothId).get()).exists)
      throw new HttpsError('already-exists','이미 심사 중인 배너가 있습니다.');
    object=await files.put(await encodeBanner(data.imageData));
  }
  const clean=async key=>{
    if(key) await files.remove(key).catch(()=>console.warn('banner_cleanup_failed',key));
  };
  const result=await db.runTransaction(async tx=>{
    if(action!=='list') await authorize(db,auth,data,tx);
    if(action==='submit' || action==='mine'){
      const ref=pending.doc(data.boothId), current=await tx.get(ref);
      if(action==='mine') return {pending:current.exists?{alt:current.get('alt'),object:current.get('object')}:null};
      if(current.exists) throw new HttpsError('already-exists','이미 심사 중인 배너가 있습니다.');
      tx.create(ref,{object,boothId:data.boothId,alt:data.alt.trim(),uid:auth.uid,createdAt:FieldValue.serverTimestamp()});
      return {submitted:true};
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
      const queue=await tx.get(pending.orderBy('createdAt').limit(100));
      const submissions=queue.docs.map(d=>({boothId:d.id,alt:d.get('alt'),object:d.get('object'),revision:d.updateTime.toMillis()}));
      return {version,booths,submissions,items:items.map(b=>({
      id:b.id,alt:b.alt,boothId:b.boothId,start:b.start,end:b.end,published:b.published,
      object:b.object,filename:b.filename || '',image:bannerPath(b.filename)
    }))};
    }
    if(data.version!==version) throw new HttpsError('aborted','다른 변경이 있습니다. 목록을 새로고침하세요.');
    const index=items.findIndex(b=>b.id===data.id), old=items[index];

    let next=state.get('next') || 1;
    const audit={updatedAt:FieldValue.serverTimestamp(),updatedBy:auth.uid};
    if(action==='approve' || action==='reject'){
      if(typeof data.boothId!=='string' || !/^[\w-]{1,128}$/.test(data.boothId)) invalid('부스를 확인하세요.');
      const ref=pending.doc(data.boothId), snap=await tx.get(ref);
      if(!snap.exists || snap.updateTime.toMillis()!==data.revision) throw new HttpsError('aborted','신청 목록을 새로고침하세요.');
      const proposal=snap.data();
      if(action==='reject'){
        tx.delete(ref);
        return {remove:proposal.object};
      }
      if(items.length>=40) invalid('배너는 최대 40개까지 등록할 수 있습니다.');
      const booth=await tx.get(db.collection('info/booths/items').doc(data.boothId));
      const rep=(await readProfile(db,proposal.uid,tx)).data();
      if(!booth.exists || booth.get('archived') || !booth.get('managerUids')?.includes(proposal.uid) ||
         rep?.status!=='active' || rep.withdrawalId || normalizeRole(rep.role)!=='booth_rep') invalid('부스 또는 담당자가 변경되었습니다.');
      const {start=null,end=null}=data;
      if(!isDate(start)||!isDate(end)||(start!=null&&end!=null&&start>=end)) invalid('노출 기간을 확인하세요.');
      const id='banner-'+String(next++).padStart(3,'0');
      tx.create(collection.doc(id),{alt:proposal.alt,object:proposal.object,boothId:data.boothId,order:next-1,
        start,end,published:true,approvedBy:auth.uid,approvedAt:FieldValue.serverTimestamp(),...audit});
      tx.delete(ref);
    } else if(!old && (action!=='save' || data.id)) invalid('배너를 확인하세요.');
    else if(action==='move') {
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
      const asset=object || old?.object;
      const filename=old?.filename;
      if(!asset && !bannerPath(filename)) invalid('이미지 파일을 선택하세요.');
      const id=old?.id || 'banner-'+String(next++).padStart(3,'0');
      tx.set(collection.doc(id),{alt,boothId,start,end,published,...(asset?{object:asset}:{filename}),order:old?.order ?? next-1,...audit});
    } else invalid('지원하지 않는 요청입니다.');
    tx.set(meta,{next,version:version+1,...audit},{merge:true});
    return {version:version+1,remove:(action==='delete'||object)?old?.object:null};
  }).catch(async error=>{
    if(error instanceof HttpsError || error.code===6) await clean(object);
    throw error;
  });
  await clean(result.remove);
  delete result.remove;
  async function image(row){
    if(!row?.object) return row;
    const {object,...rest}=row;
    return {...rest,image:await files.url(object)};
  }
  if(result.items) result.items=await Promise.all(result.items.map(image));
  if(result.submissions) result.submissions=await Promise.all(result.submissions.map(image));
  if(result.pending) result.pending=await image(result.pending);
  return result;
}

export const festivalBanners=onCall({region,enforceAppCheck:true,memory:'512MiB',concurrency:8},request=>handleBanners(request));
