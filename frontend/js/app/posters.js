// 홈 화면 홍보 포스터 목록(1:1 비율, 위에서부터 순서대로 자동으로 넘어간다).
// 지금은 예시 포스터다. 실제 포스터는 frontend/public/posters/에 정사각형 이미지를 넣고 아래에 한 줄씩 추가한다.
// - image: public 폴더 기준 경로
// - alt: 화면을 읽어 주는 기능용 설명(포스터 안 글자를 짧게)
// - href(선택): 포스터를 누르면 갈 주소. 없으면 눌러도 이동하지 않는다.
export const posters = [
  { image: "posters/sample-1.svg", alt: "학생회 부스 메뉴 예약 오픈", href: "reservation/" },
  { image: "posters/sample-2.svg", alt: "2학년 3반 분식집 떡볶이", href: "festival/" },
  { image: "posters/sample-3.svg", alt: "1학년 5반 방탈출 카페", href: "festival/" },
  { image: "posters/sample-4.svg", alt: "학생회 폐막 공연 안내" },
];
