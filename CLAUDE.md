# CLAUDE.md

순천복성고 축제 앱 복성페이(축제 기간 교내 포인트 결제·충전·예약·부스 지도) 저장소다. 운영 안내는 `README.md`에 있다.

## 작업 규칙

- **변경은 PR로 올린다.** `main`에 직접 push하지 않는다. 작업 브랜치에 커밋하고 PR을 만들며, 머지는 사용자가 요청할 때만 한다.
- PR 제목과 본문은 한국어로 쓴다. 무엇을 바꿨는지, 화면 변화가 있는지, 어떻게 확인했는지(확인하지 못한 것 포함)를 적는다.
- 다른 개발자가 PR 없이 `main`에 바로 커밋하기도 하므로, 작업 전에 최신 `main`을 받아 그 위에서 작업한다.

## 사용 환경: 모바일 전용

- **고객과 관리자·입금 확인 담당자·부스 운영자·예약 직원 모두 휴대폰으로만 사용한다.** PC 화면은 고려 대상이 아니다.
- 화면은 세로 휴대폰 폭(약 360~430px)을 기준으로 설계하고 확인한다. 가로로 긴 표나 최소 폭이 큰 요소는 휴대폰에서 옆으로 스크롤되지 않게 만든다.
- 누르는 요소는 손가락 기준(약 44px 이상)으로 잡는다. 화면 아래 고정 요소는 아이폰 홈 막대 영역(`env(safe-area-inset-bottom)`)을 고려한다.
- 축제는 야외에서 진행되므로 밝은 햇빛 아래에서도 글자가 읽히도록 명암 대비를 충분히 둔다.

## 구조

- `frontend/`: 은행 본체(React + Vite). 모든 HTML 페이지가 진입점 `frontend/js/main.jsx`를 불러오고, 주소(`index.html`, `history.html` 등)에 따라 `frontend/js/app/App.jsx`가 화면을 고른다.
  - `frontend/js/pages/`: 화면별 파일(홈 `Home.jsx`, 결제 `Pay.jsx`, 상점 `Shop.jsx`, 충전 `TopUp.jsx`, 입금 확인 `DepositReview.jsx`, 포인트 충전 `PointControl.jsx`, 설정 `Settings.jsx`, 관리자 `Admin.jsx`, 로그인 `Auth.jsx`, 가입 `Signup.jsx`, 소개 `About.jsx`, 다운로드 `Download.jsx`)
  - `frontend/js/components/`: 여러 화면이 같이 쓰는 부품(결제 내역 `HistoryList.jsx`, QR 스캐너 `Scanner.jsx` 등)
  - `frontend/js/app/`: 화면 선택(`App.jsx`), 로그인 상태(`useSession.js`), 공통 상수·등급 판별 함수(`shared.js`)
- `frontend/public/reservation/`: 학생회 부스 예약(빌드 없이 쓰는 정적 JS·CSS).
- `frontend/public/festival/`: 부스 지도(정적 JS·CSS, 층별 SVG는 `maps/`).
- `functions/bank/`: 은행 Cloud Functions. `functions/reservation/`: 예약 Cloud Functions.
- 규칙 파일: `firebase/firestore.rules`, `firebase/legacy/reservation-firestore.rules`, `firebase/database.rules.json`.

## CSS

- 색은 각 CSS 파일 맨 위 `:root`의 변수로 관리한다(`frontend/css/style.css`, `frontend/public/reservation/css/app.css`, `frontend/public/festival/style.css`). 새 색을 쓸 때는 색 코드를 직접 적지 말고 변수를 쓰거나 추가한다.
- `style.css`의 `--legacy-*` 변수는 초기 초록 테마의 잔재다.

## 성능

- 무거운 라이브러리(QR 스캐너 `@zxing/browser`, `firebase/database`, `firebase/analytics`)는 필요할 때 `import()`로 불러온다. 첫 화면 번들에 정적으로 import하지 않는다.
- Firestore에서 `users`처럼 큰 컬렉션 전체를 `onSnapshot`으로 실시간 구독하지 않는다. 필요할 때 한 번 읽거나 집계(`getCountFromServer`)를 쓴다.

## 미리보기 모드

- `npm run dev:mock`: 로그인 없이 가짜 데이터로 은행 화면을 띄운다. 주소 끝 `?role=member|booth_rep|shop|admin1|field_admin|admin3|deposit_checker`로 등급을 고른다. 자세한 내용은 `frontend/js/dev-mock/README.md`.
- GitHub Codespaces에서 열면 `.devcontainer` 설정으로 미리보기가 자동 실행된다(태블릿 브라우저에서 수정·확인 가능).
- 디자인을 바꿀 때는 이 모드로 수정 전후 화면을 휴대폰 폭(390px)으로 캡처해 사용자에게 함께 보여 준다.
- 가짜 데이터는 실제 서버 응답 모양을 흉내 낼 뿐이다. 서버와 주고받는 동작은 실제 환경에서 따로 확인한다.

## 확인 명령

- `npm test`: 프런트 단위 테스트(vitest)
- `npm run build`: 은행 프런트 빌드(`dist/`)
- `npm run test:reservation`: 예약 로직 테스트
- `node --check functions/bank/index.js`, `node --check functions/reservation/index.js`: Functions 문법 확인
