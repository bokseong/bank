# 미리보기 모드 (`npm run dev:mock`)

로그인 없이 가짜 데이터로 은행 화면을 띄우는 개발용 모드다. 실제 Firebase에는 전혀 연결하지 않는다.
`npm run build`(배포 빌드)에는 포함되지 않는다.

- 주소 끝에 `?role=`을 붙여 등급을 고른다: `member`, `shop`, `admin1`, `admin2`, `deposit_checker`
  - 예: `/bank/history.html?role=member`, `/bank/admin.html?role=admin1`
  - 화면 아래 가운데(하단 메뉴 바로 위)의 작은 선택칸으로도 바꿀 수 있다.
- 파일을 저장하면 화면이 바로 바뀐다(핫 리로드).
- 가짜 데이터는 `data.js`에 있다. 새로고침하면 처음 상태로 돌아간다.
- 학생회 부스 예약(`reservation/`)과 부스 지도(`festival/`) 화면도 가짜 데이터로 뜬다(아래 참고).

## 학생회 부스 예약·부스 지도

- 두 화면은 빌드 없이 gstatic의 Firebase를 직접 불러온다. 미리보기에서는 HTML에 import map을 넣어 그 주소를 `public/`의 가짜 모듈로 바꾼다(`vite.config.js`의 `devMock`).
- 가짜 서버는 `public/backend.js`에 있다. 예약 신청·결제(바로 완료 처리)·조회·취소, 관리자 처리(조리 시작·완료·수령·보류·취소·되돌리기), 쉬는 시간, 설정 저장, 부스 등록·수정이 동작한다.
- 상태는 탭의 sessionStorage에 남아 화면을 옮겨도 이어진다. 화면 아래 가운데 **초기화** 버튼으로 처음 상태로 돌린다.
- 등급은 주소 끝 `?role=admin|staff|member|out`(1급·2급 관리자, 부스 담당자, 로그아웃)으로 고르거나 화면 아래 선택칸으로 바꾼다. 기본은 1급 관리자다.
- 예약 조회 예시: 학번 `20317`, 이름 `김도영`, 조회 코드 `MOCK-0006-AAAA-BBBB`.
- 메뉴는 실제와 같은 `reservation/js/menu.js`를 읽는다. 푸시 알림은 미리보기에서 지원하지 않는다.

## 태블릿에서 쓰기 (GitHub Codespaces)

1. 브라우저로 저장소를 열고 **Code → Codespaces → Create codespace on main**을 누른다.
2. 준비가 끝나면 미리보기가 자동으로 켜지고, 5173번 포트 주소가 새 탭으로 열린다. 안 열리면 아래쪽 **PORTS** 탭에서 5173번의 지구본 아이콘을 누른다.
3. 열린 주소 끝에 `/bank/index.html?role=member`를 붙인다.
4. 편집기에서 파일을 고치고 저장하면 미리보기 탭이 바로 바뀐다.
5. 미리보기가 꺼져 있으면 아래 터미널에서 `npm run dev:mock`을 실행한다.
