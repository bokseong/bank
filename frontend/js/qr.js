// QR에는 공개 주문 식별자만 담습니다. 금액·상품명은 Firestore 주문 문서가 기준입니다.
export function makeOrderQr({orderId,shopId}){return `BK1|${encodeURIComponent(String(orderId))}|${encodeURIComponent(String(shopId))}`}
export function makePaymentUrl({orderId,shopId}) {
  const url = new URL(import.meta.env.BASE_URL + 'payment.html', location.origin);
  url.search = new URLSearchParams({orderId,shopId}).toString();
  return url.href;
}

export function parseOrderQr(text){
  if (/^https?:/.test(text)) {
    const url = new URL(text);
    const {orderId,shopId} = Object.fromEntries(url.searchParams);
    if (!orderId || !shopId || url.href !== makePaymentUrl({orderId,shopId})) throw new Error('축제은행 결제 링크를 확인하세요.');
    text = makeOrderQr({orderId,shopId});
  }
const parts=String(text||'').split('|');if(parts.length!==3||parts[0]!=='BK1')throw new Error('복성고 축제은행 주문 QR이 아닙니다.');let orderId,shopId;try{orderId=decodeURIComponent(parts[1]);shopId=decodeURIComponent(parts[2])}catch{throw new Error('올바르지 않은 주문 QR입니다.')}if(!/^[A-Za-z0-9_-]{10,}$/.test(orderId)||!/^[A-Za-z0-9_-]{10,}$/.test(shopId))throw new Error('올바르지 않은 주문 QR입니다.');return {orderId,shopId}}
