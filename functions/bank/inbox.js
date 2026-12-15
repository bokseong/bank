import {createHash} from 'node:crypto';
import {readProfile} from './profile-path.js';

export const inboxRef=(db,uid)=>db.collection('reservation/_alerts/inboxes').doc(uid);

// One bounded, server-only document. Each independent delivery uses the same
// stable event key on retries. A late acknowledgement cannot read newer items.
export async function remember(db,uid,key,title,body,page,until=0) {
  if (!uid) return;
  const id=createHash('sha256').update(key).digest('hex');
  return db.runTransaction(async tx=>{
    const user=await readProfile(db,uid,tx);
    if(user.get('status')!=='active' || user.get('withdrawalId') || user.get('systemMerchant')) return;
    if(['admin.html#recovery','admin.html#booths','admin.html#collector','deposit.html?review=new'].includes(page) && !['admin1','admin'].includes(user.get('role'))) return;
    const ref=inboxRef(db,uid), snap=await tx.get(ref);
    const items=snap.get('items') || [];
    if(snap.get('clearedIds')?.includes(id)) return;
    const seen=items.find(n=>n.id===id);
    if(seen) return seen;
    const item={id,title:String(title).slice(0,90),body:String(body).slice(0,320),page,until,at:Date.now(),read:false};
    tx.set(ref,{items:[item,...items.slice(0,39)]},{merge:true});
    return item;
  });
}

export async function inbox(db,uid,ids,clear) {
  const ref=inboxRef(db,uid);
  if(!clear && !Array.isArray(ids)) return {items:(await ref.get()).get('items') || []};
  const selected=new Set((clear || ids).slice(0,40));
  return db.runTransaction(async tx=>{
    const snap=await tx.get(ref);
    const items=snap.get('items') || [];
    if(clear) {
      const removed=items.filter(i=>selected.has(i.id)).map(i=>i.id);
      if(!removed.length) return {items};
      const kept=items.filter(i=>!selected.has(i.id));
      // Retain only bounded event hashes so delivery retries cannot restore cleared content.
      const clearedIds=[...removed,...(snap.get('clearedIds') || [])].slice(0,40);
      tx.update(ref,{items:kept,clearedIds});
      return {items:kept};
    }
    const updated=items.map(i=>selected.has(i.id)?{...i,read:true}:i);
    if(updated.some((i,n)=>i.read!==items[n].read)) tx.update(ref,{items:updated});
    return {items:updated};
  });
}

export async function ledgerNotice(db,snap,notify) {
  const t=snap.data(), title=({payment:'결제 완료',reservation_payment:'예약 결제 완료',refund:'환불 완료',cancellation:'결제 취소 완료',
    topup:'충전 완료',adjustment:'포인트 조정',topup_correction:'충전 정정'})[t.type];
  if(!title) return;
  const amount=t.type==='topup_correction'?-Math.abs(t.amount):t.amount;
  const body=[t.boothName,Number(amount).toLocaleString('ko-KR')+'P'].filter(Boolean).join(' · ');
  const uid=t.payerUid || t.uid;
  if(notify) return notify(db,snap.ref,uid,'ledger',title,body,'history.html');
  return remember(db,uid,snap.ref.path+'/ledger',title,body,'history.html');
}
