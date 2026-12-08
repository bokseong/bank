// GENERATED FROM public/js/menu.js. Run `npm run sync:menu` after editing the menu.
// 메뉴를 추가할 때 아래 배열에 한 줄만 더하세요.
// 형식: menu('영문-id', '표시 이름', 가격, '설명', '이모지', 판매여부, '사진 경로')
// 예시: menu('ramyeon', '라면', 2500, '따뜻한 국물 라면', '🍜')
// 사진은 선택이다. 정사각형 사진을 reservation/images/에 넣고 'images/ramyeon.jpg'처럼 적으면 이모지 대신 사진이 보인다.
// 예시: menu('ramyeon', '라면', 2500, '따뜻한 국물 라면', '🍜', true, 'images/ramyeon.jpg')
// id는 영문 소문자·숫자·하이픈만 사용하고, 한 번 사용한 id는 변경하지 않는 것이 좋습니다.
const menu = (id, name, price, description = '', emoji = '🍴', available = true, image = '') => Object.freeze({
  id, name, price, description, emoji, available, image
});

export const MENU_ITEMS = Object.freeze([
  //menu('id-code', '표시 이름', 가격, '설명', '이모지', 판매여부)
  menu('tteokbokki', '떡볶이', 3000, '매콤달콤한 떡볶이 1인분', '🌶️', true, 'images/tteokbokki.svg'),
  menu('odeng', '오뎅', 1000, '따끈한 국물 오뎅 2꼬치', '🍢', true, 'images/odeng.svg'),
  menu('takoyaki', '타코야끼', 3000, '문어가 들어간 타코야끼 6알', '🐙', true, 'images/takoyaki.svg')
]);

export function availableMenuItems() {
  return MENU_ITEMS.filter((menu) => menu.available !== false);
}

export function findMenu(menuId) {
  return MENU_ITEMS.find((menu) => menu.id === menuId) || null;
}

export function formatPrice(price) {
  return `${Number(price || 0).toLocaleString('ko-KR')}원`;
}



