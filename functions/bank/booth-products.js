import {createHash,randomUUID} from 'node:crypto';
import {HttpsError} from 'firebase-functions/v2/https';

const stale = () => { throw new HttpsError('failed-precondition','상품 목록이 변경되었습니다. 새로고침하고 다시 선택하세요.'); };

// Assign stable keys to legacy rows before their first save, independent of stock.
export function catalogProducts(products = []) {
  return products.map((item,index)=>({
    ...item,
    productId:item.productId || 'legacy-'+createHash('sha256').update(JSON.stringify(
      [index,item.name,item.price,item.description || ''])).digest('hex').slice(0,32)
  }));
}

// Older orders and clients may omit IDs. Never guess between identical rows.
export function legacyMatch(products,line) {
  const named=products.filter(item=>item.name===line.name);
  const priced=named.filter(item=>item.price===line.price);
  return priced.length===1 ? priced[0] : named.length===1 ? named[0] : null;
}

export function saveProducts(previous,products) {
  const old=catalogProducts(previous), used=new Set();
  return products.map(({productId,...fields})=>{
    let prior;
    if (productId !== undefined && productId !== null) {
      prior=old.find(item=>item.productId===productId);
      if (!prior) stale();
    } else if (productId === undefined) {
      // New editors explicitly send null for newly added rows.
      prior=legacyMatch(old,fields);
      if (!prior && old.some(item=>item.name===fields.name)) stale();
    }
    if (prior && used.has(prior.productId)) stale();
    const key=prior?.productId || randomUUID();
    used.add(key);
    return {...fields,productId:key,soldOut:prior?.soldOut===true};
  });
}
