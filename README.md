# 복성고 축제은행

복성고 축제에서 포인트 결제, 부스 안내, 예약과 대기 관리를 함께 제공하는 웹 앱입니다. 학생은 지도에서 부스를 찾고 예약한 뒤, **내 대기 현황**에서 순번과 준비 상태를 확인할 수 있습니다. 이 문서는 현재 브랜치 기준이며, 운영 사이트에는 배포가 완료된 기능이 표시됩니다.

[축제은행 홈](https://bokseong.github.io/bank/) · [부스 지도](https://bokseong.github.io/bank/festival/) · [학생회 예약](https://bokseong.github.io/bank/reservation/) · [내 대기 현황](https://bokseong.github.io/bank/reservations.html) · [앱 설치 안내](https://bokseong.github.io/bank/download.html)

## 학생 이용 안내

| 하려는 일 | 이용 방법 |
| --- | --- |
| 부스 찾기 | 층별 지도에서 장소를 누르면 부스 소개, 상품, 가격과 운영 상태가 표시됩니다. 표 보기에서는 카테고리와 위치로 목록을 좁힐 수 있습니다. |
| 반 부스 예약 | 부스 상세 화면에서 예약합니다. 온라인 예약과 현장 QR 결제는 같은 대기열을 사용하며, 이미 대기 중인 학생은 같은 부스에서 다시 결제해도 대기표가 늘어나지 않습니다. |
| 학생회 예약 | 학생회 예약 페이지에서 메뉴와 수량을 선택하고 결제 방식을 정합니다. 학생회 예약의 대기 순번도 내 대기 현황에서 볼 수 있습니다. |
| 포인트 충전 | 자동 충전을 신청하면 송금할 금액과 기한이 표시됩니다. 만료된 요청은 처리됨·미지급으로 표시되며, 입금 확인 전에는 포인트를 지급하지 않습니다. |
| 결제와 환불 | 부스에서 발급한 주문 QR로 결제하고 거래 내역에서 결과를 확인합니다. 일반 상점은 거래 당사자가 취소를 요청하고 상대방이 승인합니다. 반 부스는 담당자가 판매 내역에서 환불할 수 있습니다. 환불은 포인트로 처리합니다. |

### 대기 상태와 알림

반 부스는 접수와 동시에 **준비 중**으로 표시됩니다. 담당자는 앞 10팀 중 준비가 끝난 팀을 골라 **준비 완료**로 바꾸고, 실제로 가져가면 **수령 완료**로 처리합니다. 현장 결제로만 접수한 팀은 마지막 결제까지 환불하면 대기표가 취소됩니다. 일부만 환불했거나 별도 온라인 예약이 있으면 대기표가 유지됩니다.

**내 대기 현황**에서는 전체 또는 부스별로 푸시 알림을 설정할 수 있습니다. 기본 알림은 앞에 한 팀이 남았을 때와 내 차례가 됐을 때입니다. 부스가 한 번에 5팀을 받으면 앞에 5팀이 남았을 때도 알려줍니다. 사용자가 원하는 알림 시점을 여러 개 추가할 수 있으며, 반 부스의 준비·수령 상태 변경도 알림에 반영됩니다.

아이폰과 아이패드는 웹 앱을 **홈 화면에 추가한 뒤, 추가한 아이콘으로 열어** 알림을 허용해야 합니다. [앱 설치 안내](https://bokseong.github.io/bank/download.html)

## 역할별 운영

| 역할 | 주요 기능 |
| --- | --- |
| 일반 회원 | 개인 결제, 자동 충전 신청, 본인 거래·예약 조회 |
| 부스 대표 | 일반 모드에서는 회원 기능을 사용합니다. 재인증 후 상점 모드에서 배정된 부스의 소개·상품·가격·카테고리·휴식·품절·회차당 처리 팀 수를 관리하고, 대기표 처리와 판매·환불을 진행합니다. |
| 입금 확인 담당자 | 자동 충전 요청과 입금 알림 대조, 확인이 필요한 건 검토 |
| 3급 관리자 | 활성 상태인 일반 회원과 부스 대표 모두에게 수동 충전, 본인 예약 조회 |
| 2급 관리자 | 활성 상태인 일반 회원과 부스 대표 모두에게 수동 충전, 본인 예약 조회, 배정된 부스의 예약 조회·운영 |
| 1급 관리자 | 계정 등급·상태와 담당 부스 배정, 행사 설정, 부스·예약 운영, 거래·감사 기록 조회 |

기존 상점의 잔액과 원거래 기록은 1급 관리자가 원래 부스에 연결하면 해당 부스의 상점 모드에서 조회하고 환불할 수 있습니다.

부스 대표는 부스 관리 페이지에서 **휴식·품절 전에 발급한 유효한 QR 결제를 받을지** 선택할 수 있습니다. 기본값은 허용입니다. 부스 상점 모드에서 개인 결제나 학생회 예약을 하려면 먼저 일반 모드로 돌아가야 합니다.

## 프로젝트 구성

| 경로 | 담당 기능 |
| --- | --- |
| [frontend](frontend/) | React·Vite 기반 은행 화면, 관리자·부스 관리, 내 대기 현황과 PWA |
| [frontend/public/festival](frontend/public/festival/) | 층별 지도, 부스 상세·검색, 부스 편집 화면 |
| [frontend/public/reservation](frontend/public/reservation/) | 학생회 메뉴 예약, 예약 확인, 운영실 |
| [functions](functions/) | 은행·충전·결제·환불, 반 부스 대기열, 푸시 알림과 감사 기록 |
| [reservation-functions](reservation-functions/) | 학생회 예약·결제 확인, 대기 순서와 수령 처리 |
| [collector-android](collector-android/) | 입금 확인 담당자가 사용하는 Android 앱 |

로그인에는 Firebase Authentication을 사용합니다. Firestore는 계정·거래·예약 등 현재 운영 상태를 관리하고, Realtime Database는 거래·예약·운영 변경 감사 기록을 보관합니다. 웹은 GitHub Pages로 제공하며 Cloud Functions가 권한 확인과 상태 변경을 처리합니다.

## 로컬에서 실행하기

저장소 루트에서 PowerShell을 엽니다. 웹 빌드의 GitHub Actions 환경은 Node.js 24이며, Cloud Functions의 런타임은 Node.js 22입니다. 화면을 둘러보려면 모의 데이터를 사용하는 개발 서버를 실행하고 터미널에 표시된 주소를 엽니다.

```powershell
npm.cmd ci
npm.cmd run dev:mock
```

모의 데이터로 확인할 수 있는 화면과 사용 방법은 [개발용 미리보기 안내](frontend/js/dev-mock/README.md)에 있습니다. 실제 입금, 푸시 수신, 서버의 권한 검사는 별도의 통합 검증이 필요합니다.

### 테스트와 빌드

```powershell
npm.cmd test
npm.cmd run test:reservation
npm.cmd run build
```

빌드 결과는 `dist/`에 생성됩니다. 데모용 Firebase 에뮬레이터를 사용하는 백엔드 회귀 테스트는 [은행·부스 테스트](functions/test/)와 [학생회 예약 테스트](reservation-functions/test/)에 있습니다. `main`에 반영되면 GitHub Actions가 웹 테스트와 빌드를 거쳐 Pages를 배포합니다.

`functions/`나 `reservation-functions/`가 바뀐 채로 `main`에 반영되면 [Functions 배포 워크플로](.github/workflows/deploy-functions.yml)가 테스트 후 Cloud Functions를 배포합니다. Actions 탭에서 직접 실행할 수도 있습니다. 쓰려면 저장소 Secret `FIREBASE_SERVICE_ACCOUNT`에 `hs-bokseong` 프로젝트 서비스 계정 키(JSON 전체)를 등록해야 합니다. 규칙 파일(`firestore.rules`, `reservation-firestore.rules`, `database.rules.json`)은 자동 배포하지 않으니 `firebase deploy --only firestore:rules,database`로 따로 배포합니다.
