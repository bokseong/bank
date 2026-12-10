export const festivalCategories = ['전시', '체험', '먹거리', '기타'];

export function publicBoothCategory(category) {
  if (category === '게임') return '체험';
  return festivalCategories.includes(category) ? category : '기타';
}
