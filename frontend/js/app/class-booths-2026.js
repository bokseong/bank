// 2026 반별 부스 구성(학생회 「반별부스 최종 정리」와 반별 부스 기획서 응답 기준).
// 1급 관리자가 부스 관리의 '반별 부스 한 번에 만들기'로 등록한다. 메뉴는 부스 대표가 넣고,
// 여기서는 빙고 참여 칸용 0원 입장권만 넣는다. 위치는 festival/maps/rooms.json의 교실 칸이다.
const room = (grade, cls) => ({ floor: grade + 1, roomId: `c${grade}-${cls}` });

export const CLASS_BOOTHS_2026 = [
  { ...room(1, 1), category: '체험', name: '오지치가', description: '어두운 분위기와 공포 요소로 꾸민 귀신의 집. 곳곳에 숨은 귀신과 예상 못 한 상황을 지나며 스릴을 즐겨요.' },
  { ...room(1, 2), category: '먹거리', name: '2반의 라면 가게', description: '여러 가지 컵라면과 음료를 파는 부스. 부스 체험 후 배고플 때 들르세요.' },
  { ...room(1, 3), category: '먹거리', name: '떡파민 분식', description: "'떡볶이를 먹을 때 나오는 도파민'. 떡볶이와 어묵 국물을 즐길 수 있어요." },
  { ...room(1, 4), category: '체험', name: '4반박스', description: '어두운 교실을 안락하게 꾸민 영화관. 먹거리와 함께 친구들과 영화를 봐요.' },
  { ...room(1, 5), category: '먹거리', name: '카페시네마', description: '영화를 보며 달달한 음료로 쉬어 가는 카페.' },
  { ...room(1, 6), category: '체험', name: '방탈출', description: '공포 분위기 속에서 미션을 풀고 교실을 탈출하는 방탈출.' },
  { ...room(1, 7), category: '기타', name: '동물의 왕국', description: '아프리카 동물의 왕국을 꾸민 포토존. 동물들과 사진을 찍고 음료도 마실 수 있어요.' },
  { ...room(1, 8), category: '체험', name: '캐치캐치 노래방', description: '노래를 부르며 스트레스를 풀고 간식도 받는 노래방.' },
  { ...room(2, 1), category: '체험', name: '복성영화관', description: '부스 돌다 지쳤을 때 쉬어 가는 쉼터. 평소 보기 힘든 영화를 틀어 줘요.' },
  { ...room(2, 2), category: '기타', name: '아쿠아리움', description: '반 전체를 아쿠아리움으로 꾸민 포토존.' },
  { ...room(2, 3), category: '체험', name: '타로카페', description: '타로를 보면서 음료와 먹거리를 즐기는 카페.' },
  { ...room(2, 4), category: '체험', name: '찜질방', description: '찜질방 먹거리를 먹으며 찜질방 놀이를 즐겨요.' },
  { ...room(2, 5), category: '먹거리', name: '터키 아이스크림 5반점', description: '달콤한 아이스크림콘을 파는 부스. 유쾌한 밀당도 함께 즐겨요.' },
  { ...room(2, 6), category: '먹거리', name: '호떡? 와플? 못 참지', description: '호떡, 와플, 에이드를 저렴하게 파는 부스.' },
  { ...room(2, 7), category: '먹거리', name: '팝콘의 정석', description: '고소하고 바삭한 팝콘을 파는 부스.' },
  { ...room(2, 8), category: '먹거리', name: '한정선', description: '' },
];

export const ENTRY_TICKET = { name: '입장권', price: 0, ticket: true, description: '' };

// saveFestivalBooth에 보낼 값. 새 부스는 id 없이 위치로 만든다(서버가 위치로 id를 정한다).
export function classBoothPayload(booth) {
  return { ...booth, visible: true, products: [ENTRY_TICKET] };
}
