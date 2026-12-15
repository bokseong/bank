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

const LIMITS = {groups:5, options:10, name:30, extra:100000};

// 부스 대표가 보낸 옵션 묶음을 검사해 저장할 모양으로 바꾼다.
// multi: 여러 개 고르기(체크박스), required: 하나 이상 꼭 고르기.
export function normalizeOptionGroups(input) {
  if (input === undefined || input === null) return [];
  const bad = () => { throw new HttpsError('invalid-argument','옵션 이름과 추가금을 확인하세요.'); };
  if (!Array.isArray(input) || input.length > LIMITS.groups) bad();
  return input.map(group => {
    const name = String(group?.name || '').trim();
    if (!name || name.length > LIMITS.name || !Array.isArray(group.options) || !group.options.length || group.options.length > LIMITS.options) bad();
    const options = group.options.map(option => {
      const optionName = String(option?.name || '').trim(), extra = Number(option?.extra ?? 0);
      if (!optionName || optionName.length > LIMITS.name || !Number.isSafeInteger(extra) || extra < 0 || extra > LIMITS.extra) bad();
      return {name:optionName, extra};
    });
    return {name, multi:group.multi === true, required:group.required === true, options};
  });
}

// 주문 한 줄의 옵션 선택(choices[묶음] = 고른 항목 번호들)을 검사하고 한 개 가격과 표시 이름을 계산한다.
export function priceLine(product, choices) {
  const groups = Array.isArray(product.optionGroups) ? product.optionGroups : [];
  const bad = () => { throw new HttpsError('failed-precondition','옵션을 다시 선택하세요.'); };
  if (choices === undefined || choices === null) choices = [];
  if (!Array.isArray(choices) || choices.length > groups.length) bad();
  let price = product.price;
  const picked = [];
  groups.forEach((group, groupIndex) => {
    const raw = choices[groupIndex] ?? [];
    if (!Array.isArray(raw)) bad();
    const seen = new Set(raw);
    if (seen.size !== raw.length || raw.some(i => !Number.isInteger(i) || i < 0 || i >= group.options.length)) bad();
    if (!group.multi && raw.length > 1) bad();
    if (group.required && !raw.length) bad();
    [...raw].sort((a, b) => a - b).forEach(i => {
      price += group.options[i].extra;
      picked.push(group.options[i].name);
    });
  });
  if (!Number.isSafeInteger(price)) bad();
  return {price, options:picked, name: picked.length ? `${product.name} (${picked.join(', ')})` : product.name,
    key: JSON.stringify(groups.map((_, i) => [...(choices[i] ?? [])].sort((a, b) => a - b)))};
}
