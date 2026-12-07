# 미리보기 모드 (`npm run dev:mock`)

로그인 없이 가짜 데이터로 은행 화면을 띄우는 개발용 모드다. 실제 Firebase에는 전혀 연결하지 않는다.
`npm run build`(배포 빌드)에는 포함되지 않는다.

- 주소 끝에 `?role=`을 붙여 등급을 고른다: `member`, `shop`, `admin1`, `admin2`, `deposit_checker`
  - 예: `/bank/history.html?role=member`, `/bank/admin.html?role=admin1`
  - 화면 아래 가운데(하단 메뉴 바로 위)의 작은 선택칸으로도 바꿀 수 있다.
- 파일을 저장하면 화면이 바로 바뀐다(핫 리로드).
- 가짜 데이터는 `data.js`에 있다. 새로고침하면 처음 상태로 돌아간다.
- 예약(`reservation/`)과 부스 지도(`festival/`) 화면은 외부 Firebase 스크립트를 직접 불러오므로 이 모드에서 데이터가 나오지 않는다.
