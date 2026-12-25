// 회원 이름은 최대 20자다. 입력된 성, 이름, 전체 이름을 한 번의 array-contains로 찾는다.
export const normalizeSearchName = text => String(text ?? '').normalize('NFC').replace(/\s+/gu, '').toLowerCase();

export function nameParts(name) {
  const chars = Array.from(normalizeSearchName(name)).slice(0, 20);
  const parts = new Set();
  for (let start = 0; start < chars.length; start++) {
    let part = '';
    for (let end = start; end < chars.length; end++) {
      part += chars[end];
      parts.add(part);
    }
  }
  return [...parts];
}
