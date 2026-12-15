// 메뉴 옵션(객관식·체크박스) 계산. 서버(functions/bank/booth-products.js priceLine)와 같은 규칙이다.
// choices[묶음 번호] = 고른 항목 번호 배열.

export const optionGroupsOf = (product) => (Array.isArray(product?.optionGroups) ? product.optionGroups : []);
export const hasOptions = (product) => optionGroupsOf(product).length > 0;
// 0원 상품(입장권 등)은 수량 대신 선택만 하고 1장씩 받는다.
export const isSingleFree = (product) => !hasOptions(product) && Number(product?.price) === 0;

export function emptyChoices(product) {
  return optionGroupsOf(product).map(() => []);
}

export function toggleChoice(product, choices, groupIndex, optionIndex) {
  const group = optionGroupsOf(product)[groupIndex];
  return choices.map((picked, i) => {
    if (i !== groupIndex) return picked;
    if (picked.includes(optionIndex)) return group.required && !group.multi ? picked : picked.filter((n) => n !== optionIndex);
    return group.multi ? [...picked, optionIndex].sort((a, b) => a - b) : [optionIndex];
  });
}

export function missingRequired(product, choices) {
  return optionGroupsOf(product).filter((group, i) => group.required && !(choices[i] || []).length).map((group) => group.name);
}

export function linePrice(product, choices = []) {
  return optionGroupsOf(product).reduce((sum, group, i) => sum + (choices[i] || []).reduce((s, n) => s + (group.options[n]?.extra || 0), 0), Number(product.price) || 0);
}

export function optionNames(product, choices = []) {
  return optionGroupsOf(product).flatMap((group, i) => [...(choices[i] || [])].sort((a, b) => a - b).map((n) => group.options[n]?.name).filter(Boolean));
}

export function lineName(product, choices = []) {
  const names = optionNames(product, choices);
  return names.length ? `${product.name} (${names.join(', ')})` : product.name;
}

export function lineKey(index, choices = []) {
  return `${index}:${JSON.stringify(choices.map((c) => [...c].sort((a, b) => a - b)))}`;
}

// 손님에게 보이는 가격: 옵션 추가금이 있으면 "1,500원부터".
export function startsFrom(product) {
  return optionGroupsOf(product).some((group) => group.options.some((o) => o.extra > 0));
}
