// 반 부스 분류. 예전 '전시'는 '기타'로, '게임'은 '체험'으로 본다.
export const festivalCategories = ['체험', '먹거리', '기타'];

export function publicBoothCategory(category) {
  if (category === '게임') return '체험';
  if (category === '전시') return '기타';
  return festivalCategories.includes(category) ? category : '기타';
}
