const key=uid=>'festival:pending-payment:'+uid;
const day=86400000;
export function outstandingPayments(uid,now=Date.now()){
  try{
    const saved=JSON.parse(localStorage.getItem(key(uid))||'[]');
    const valid=saved.filter(x=>x && /^[\w-]{1,160}$/.test(x.id) && ['qr','council'].includes(x.kind) &&
      Number.isSafeInteger(x.at) && now-x.at<day && now>=x.at);
    if(valid.length!==saved.length)store(uid,valid);
    return valid;
  }catch{return [];}
}
function store(uid,rows){
  if(rows.length)localStorage.setItem(key(uid),JSON.stringify(rows));
  else localStorage.removeItem(key(uid));
}
export function trackPayment(uid,kind,id,keep=true){
  try{
    const rows=outstandingPayments(uid).filter(x=>x.kind!==kind||x.id!==id);
    if(keep)rows.push({kind,id,at:Date.now()});
    store(uid,rows);
    if(!keep)window.dispatchEvent(new Event('festival-payment'));
  }catch{/* Storage may be disabled. Never repeat a charge because a marker failed. */}
}
export function paymentUnclear(error){
  return !error?.code || ['functions/aborted','functions/unavailable','functions/deadline-exceeded','functions/internal',
    'functions/unknown','unavailable','deadline-exceeded'].includes(error.code);
}
export async function recoverPayments(uid,read){
  let paid=0,closed=0,unknown=0;
  for(const {kind,id} of outstandingPayments(uid)){
    let status;
    try{status=await read(kind,id);}catch(error){
      if(error.details?.reason==='expired')status='expired';
    }
    if(status==='paid')paid++;
    else if(['cancelled','expired','refunded'].includes(status))closed++;
    else {unknown++;continue;}
    trackPayment(uid,kind,id,false);
  }
  return {paid,closed,unknown};
}
