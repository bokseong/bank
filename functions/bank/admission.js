import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { HttpsError } from 'firebase-functions/v2/https';
import { logger } from 'firebase-functions';

const lanes = new Map();
// Bound concurrent Firestore work per instance. One slot covers one amount,
// including all the waiting requests for it.
const pools = new Map();
async function limitedDrain(db,resource,key,jobs) {
  const kind=resource.split(':')[0];
  const limit=kind==='deposit'?12:kind==='topup'?4:kind==='payment'?12:0;
  const ref=db.doc('bank/internal/admissionLeases/'+key);
  if (!limit) return drain(ref,key,jobs);
  if(!pools.has(kind)) pools.set(kind,{running:0,waiting:[]});
  const pool=pools.get(kind);
  if(pool.running>=limit) await new Promise(resolve=>pool.waiting.push(resolve));
  else pool.running++;
  try {await drain(ref,key,jobs);}
  finally {
    const next=pool.waiting.shift();
    if(next) next(); else pool.running--;
  }
}
const leaseMs = 10000;

// A short admission lease limits competing instances. Only the business
// transaction decides ownership, idempotency, balances and ticket numbers.
async function acquire(ref, deadline) {
  let backoff = 35;
  while (Date.now() < deadline) {
    const snapshot = await ref.get();
    if (!snapshot.exists || snapshot.get('until') <= Date.now()) {
      const data = {until: Date.now() + leaseMs};
      try {
        const result = snapshot.exists
          ? await ref.update(data, {lastUpdateTime:snapshot.updateTime})
          : await ref.create(data);
        return {until:data.until,version:result.writeTime};
      } catch (error) {
        if (![5,6,9,10].includes(error.code)) throw error;
      }
    }
    await delay(backoff + Math.random()*backoff);
    backoff = Math.min(250,backoff*1.5);
  }
  throw busy();
}
function busy() {
  return new HttpsError('aborted','요청이 몰리고 있습니다. 잠시 후 같은 요청을 다시 확인해 주세요.');
}

async function release(ref,lease) {
  if (!lease) return;
  try { await ref.delete({lastUpdateTime:lease.version}); }
  catch (error) {
    if (![5,9].includes(error.code)) logger.warn('Admission lease will expire',{code:error.code});
  }
}

async function drain(ref,key,queue) {
  let lease;
  while (queue.length) {
    const job=queue[0];
    let group=[job],results;
    try {
      if (Date.now() >= job.deadline) throw busy();
      if (lease && lease.until-Date.now()<leaseMs/2) {
        await release(ref,lease);
        lease=null;
      }
      lease ||= await acquire(ref,job.deadline);
      group=takeGroup(queue);
      results=await settle(group);
    } catch (error) { results=group.map(()=>({error})); }
    queue.splice(0,group.length);
    if (!queue.length) {
      await release(ref,lease);
      lease=null;
    }
    results.forEach(({value,error},i)=>error ? group[i].reject(error) : group[i].resolve(value));
  }
  lanes.delete(key);
}

// One payer and one order per group, with no reordering across repeated IDs.
function takeGroup(queue) {
  const group=[], uids=new Set(), orders=new Set();
  for(const job of queue) {
    const {uid,orderId}=job.input;
    if (group.length>0 && queue[0].input.single) break;
    if (group.length>=(queue[0].input.batchLimit ?? 16) || queue[0].work!==job.work || queue[0].input.groupKey!==job.input.groupKey || uids.has(uid) || (orderId && orders.has(orderId))) break;
    group.push(job);
    uids.add(uid);
    if(orderId) orders.add(orderId);
  }
  return group;
}

// A validation error rolls back the whole transaction before splitting it.
// A transient failure is returned to the caller for an idempotent retry.
async function settle(group) {
  try {
    const values=await group[0].work(group.map(job=>job.input));
    return values.map(value=>({value}));
  } catch(error) {
    if (group.length>1 && error instanceof HttpsError && error.code!=='aborted') {
      const mid=Math.floor(group.length/2);
      return [...await settle(group.slice(0,mid)),...await settle(group.slice(mid))];
    }
    return group.map(()=>({error}));
  }
}

export function inOrder(db,resource,work,input,waitMs=45000) {
  const key=createHash('sha256').update(resource).digest('hex');
  return new Promise((resolve,reject)=>{
    const job={work,input,resolve,reject,deadline:Date.now()+waitMs};
    const queue=lanes.get(key);
    if (queue) { queue.push(job); return; }
    const jobs=[job];
    lanes.set(key,jobs);
    void limitedDrain(db,resource,key,jobs);
  });
}
