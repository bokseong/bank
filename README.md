# 복성고 축제은행

복성고 축제에서 포인트 결제, 부스 안내, 예약과 대기 관리를 함께 제공하는 웹 앱입니다. 학생은 지도에서 부스를 찾고 예약한 뒤, **내 대기 현황**에서 순번과 준비 상태를 확인할 수 있습니다. 이 문서는 현재 브랜치 기준이며, 운영 사이트에는 배포가 완료된 기능이 표시됩니다.

[축제은행 홈](https://bokseong.github.io/bank/) · [부스 지도](https://bokseong.github.io/bank/festival/) · [학생회 예약](https://bokseong.github.io/bank/reservation/) · [내 대기 현황](https://bokseong.github.io/bank/reservations.html) · [앱 설치 안내](https://bokseong.github.io/bank/download.html)

## 현장 대응 · 한 사람의 기록 찾기

**학생이 “입금했는데 포인트가 안 들어왔어요”라고 하면** 학번으로 로그인 UID를 찾고, 그 UID로 충전 신청을 조회하세요. 그다음 신청에 기록된 `transactionId`로 실제 지급 원장을 엽니다. 같은 금액이 다시 배정될 수 있으므로 접수 시각(KST)과 충전 신청 ID도 함께 대조합니다.

1. **대상자 확인** — [학번 색인](https://console.firebase.google.com/project/hs-bokseong/firestore/databases/-default-/data/~2Fusers~2F_directory~2FstudentIds)에서 해당 학번의 문서를 열고 `uid` 값을 복사합니다. 학번이 없는 교사는 Firebase Authentication의 사용자 목록에서 확인한 UID로 시작합니다.
2. **현재 잔액·역할 확인** — [프로필 색인](https://console.firebase.google.com/project/hs-bokseong/firestore/databases/-default-/data/~2Fusers~2F_directory~2FprofileIds)에서 문서 ID가 그 UID인 항목을 엽니다. `profileId`가 가리키는 `users/{profileId}`에서 `balance`와 `role`을 확인합니다. 예를 들어 프로필 문서 ID가 `admin2-2101`이어도 아래 조회값은 처음 복사한 로그인 UID입니다.
3. **문제 건 조회** — Firestore **데이터 → 쿼리 빌더**에서 아래 범위와 경로를 선택하고 조건을 추가한 뒤 **실행**합니다. `<UID>`에는 복사한 값을 **문자열**로 입력합니다. [Firebase 콘솔 쿼리 빌더 사용법](https://firebase.google.com/docs/firestore/using-console?hl=ko#query_data)

| 문의 | 쿼리 범위와 경로 | 조건 | 결과에서 확인할 내용 |
| --- | --- | --- | --- |
| 입금했는데 포인트가 안 들어옴 | 컬렉션 `bank/topup/topUpOrders` | `uid == <UID>` | 요청 시각·기한, 고유 금액(`transferAmount`), 지급 포인트(`requestedPoints`), `status`. 지급된 신청의 `transactionId`는 원장 문서 ID입니다. `depositEventId`가 있으면 `bank/topup/depositEvents/{depositEventId}`에서 입금 대조 결과를 확인합니다. |
| 충전 신청은 했는데 송금할 금액이 안 뜸 | 컬렉션 `bank/topup/topUpOrderQueues` | `uid == <UID>` | `waiting`이면 금액 배정 대기 중입니다. `assigned`이면 `orderId`로 위 충전 신청을 엽니다. |
| 잔액이 예상과 다르거나 두 번 결제된 것 같음 | 컬렉션 `bank/ledger/transactions` | `participantUids array-contains <UID>` | 같은 시각대의 거래 종류, 금액, 주문 ID를 대조합니다. 두 건이 있다면 각각의 문서 ID와 `originalTransactionId`를 확인해 결제와 취소 한 쌍인지 구분합니다. |
| 결제 취소·환불이 끝나지 않음 | 컬렉션 `bank/ledger/cancellationRequests` | `participantUids array-contains <UID>` | 요청의 `status`를 확인합니다. 원결제 문서 ID를 이미 알면 `bank/ledger/cancellationRequests/{원거래ID}`를 바로 엽니다. |
| 학생회 예약이 보이지 않음 | 컬렉션 `reservation/council/tickets` | `customerUid == <UID>` | 예약 문서 ID, `currentStatus`, `paymentStatus`를 확인합니다. 수령 완료 후 보관된 건은 RTDB의 `/audit/reservations/pickups/{예약ID}`에서 찾습니다. 결제 거래 ID만 있으면 `/archivedPayments/{거래ID}`로 보관된 예약 ID를 찾을 수 있습니다. |
| 어느 일반·동아리 부스를 예약했는지 모름 | **컬렉션 그룹** `tickets` | `uid == <UID>` | 모든 부스에서 이 사용자의 대기표를 찾습니다. 결과 문서 경로의 `reservation/{boothId}`가 부스이고, `number`가 대기 번호, `status`가 준비·수령 상태입니다. |
| 일반 부스 유료 예약을 시작했지만 대기표가 없음 | 컬렉션 `bank/checkout/orders` | `bookingUid == <UID>` | 주문의 `status`와 `expiresAt`을 확인합니다. 결제 완료 주문에 `waitRowId`가 있으면 `reservation/{festivalBoothId}/tickets/{waitRowId}`에서 대기표를 엽니다. |

**기록을 찾은 뒤 조치하는 화면** — 입금 확인 담당자나 1급 관리자는 충전 신청의 금액·시각을 은행 거래내역과 대조합니다. 기한 내 입금이 확인된 보류 건은 **입금 확인·지급**, 연결된 검토 건은 **은행 내역 대조 후 지급**으로 처리합니다. 이미 `paid`인 건은 연결된 원장을 확인하고, 대상이 불분명한 건은 지급을 보류합니다. [입금 확인 화면](https://bokseong.github.io/bank/deposit.html)

학생회 예약 결제가 원장에 있는데 예약에 반영되지 않았거나 환불이 처리 중이면, 1급 관리자가 **일반 관리 → 결제 처리 확인 → 상태 확인**을 엽니다. 표시된 ID가 문의 건과 일치할 때 해당 행의 **다시 처리**를 사용한 뒤 원장과 예약 상태를 다시 확인합니다. [관리자 화면](https://bokseong.github.io/bank/admin.html)

## 학생 이용 안내

| 하려는 일 | 이용 방법 |
| --- | --- |
| 부스 찾기 | 층별 지도에서 장소를 누르면 부스 소개, 상품, 가격과 운영 상태가 표시됩니다. 표 보기에서는 카테고리와 위치로 목록을 좁힐 수 있습니다. |
| 반 부스 예약 | 부스 상세 화면에서 예약합니다. 온라인 예약과 현장 QR 결제는 같은 대기열을 사용하며, 이미 대기 중인 학생은 같은 부스에서 다시 결제해도 대기표가 늘어나지 않습니다. |
| 학생회 예약 | 학생회 예약 페이지에서 메뉴와 수량을 선택하고 결제 방식을 정합니다. 학생회 예약의 대기 순번도 내 대기 현황에서 볼 수 있습니다. |
| 포인트 충전 | 자동 충전을 신청하면 송금할 금액과 기한이 표시됩니다. 만료된 요청은 처리됨·미지급으로 표시되며, 입금 확인 전에는 포인트를 지급하지 않습니다. |
| 결제와 환불 | 부스에서 발급한 주문 QR로 결제하고 거래 내역에서 결과를 확인합니다. 일반 상점은 거래 당사자가 취소를 요청하고 상대방이 승인합니다. 반 부스는 담당자가 판매 내역에서 환불할 수 있습니다. 환불은 포인트로 처리합니다. |

### 대기 상태와 알림

개인 모드에서 예약 대기 알림은 처음 로그인할 때 켜져 있습니다. 홈에서 **이 기기에서 알림 받기**를 누르고 브라우저 알림을 허용하면 사이트를 닫은 뒤에도 받을 수 있습니다. **설정 → 예약 대기 알림 → 전체 푸시 알림**에서 끄거나 다시 켤 수 있으며, 선택은 같은 계정으로 다시 로그인해도 유지됩니다.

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
| [functions/bank](functions/bank/) | 은행·충전·결제·환불, 반 부스 대기열, 푸시 알림과 감사 기록 |
| [functions/reservation](functions/reservation/) | 학생회 예약·결제 확인, 대기 순서와 수령 처리 |
| [collector-android](collector-android/) | 입금 확인 담당자가 사용하는 Android 앱 |
| [firebase](firebase/) | 현재 배포하는 Firestore·Realtime Database 규칙과 인덱스. 예전 예약 DB 설정은 [legacy](firebase/legacy/)에 보관 |
| [scripts/accounts](scripts/accounts/) | 계정 초기 등록, 입금 확인 기기 등록 및 계정 입력 예시 |
| [scripts/firestore](scripts/firestore/) | Firestore 이전·정리 도구, 경로 대응표와 운영 절차 |
| [scripts/assets](scripts/assets/) | 축제 지도 배치 데이터, 지도·PWA 아이콘 생성 도구 |
| [tests](tests/) | 은행 감사·대기열과 학생회 예약의 단위 테스트 |

Firebase는 `functions/`를 `default` 코드베이스로, `functions/reservation/`을 `reservation` 코드베이스로 각각 배포합니다. 두 패키지에서 의존성을 설치할 때는 저장소 루트에서 `npm ci --prefix functions`와 `npm ci --prefix functions/reservation`을 실행합니다.

로그인에는 Firebase Authentication을 사용합니다. Firestore는 계정·거래·예약 등 현재 운영 상태를 관리하고, Realtime Database는 거래·예약·운영 변경 감사 기록을 보관합니다. 웹은 GitHub Pages로 제공하며 Cloud Functions가 권한 확인과 상태 변경을 처리합니다.

## 데이터베이스 경로 안내

Firestore는 `(default)` 데이터베이스 하나를 사용합니다. `users`, `bank`, `reservation`, `info`, `bingo`는 그 안의 최상위 컬렉션입니다. 아래 중괄호는 문서마다 달라지는 ID를 뜻합니다. **현재 잔액**은 사용자 프로필의 `balance`, **금액이 바뀐 내역**은 Firestore 거래 원장, **처리 당시의 감사 기록**은 Realtime Database(RTDB)에서 확인합니다.

### Firestore · 계정, 부스, 행사 설정

| 경로 | 저장 내용 |
| --- | --- |
| `users/{profileId}` | 이름, 학번, 교사 여부, 로그인 UID, 역할, 계정 상태, 현재 잔액. 일반 부스 정산 계정도 이 컬렉션에 있으며 학생회 예약 정산 계정은 `users/reservation-system`입니다. |
| `users/_directory/profileIds/{uid}` | 로그인 UID에 해당하는 현재 프로필 문서 ID. 거래에 기록된 UID로 계정을 찾을 때 사용합니다. |
| `users/_directory/studentIds/{학번}` | 학번을 등록한 계정의 UID. 가입·학번 변경 시 중복을 확인하는 색인입니다. |
| `users/_directory/profileChangeRequests/{id}` | 프로필 변경 신청, 요청한 값과 처리 상태 |
| `info/site` | 사이트 이름·공지, 운영 여부, 결제·충전 한도와 정책 |
| `info/booths/items/{boothId}` | 부스 이름·소개·지도 위치, 상품 목록과 가격, 담당자·정산 계정 연결, 휴식·품절·현장 QR 정책, 마지막 대기 번호 |
| `info/internal` 및 하위 `privateConfig` | 서버가 확인하는 데이터 이전 완료 상태와 푸시 발송용 내부 설정 |
| `bingo/state/boards/{uid}`, `bingo/state/officers/{uid}`, `bingo/state/pickups/{uid}` | 참가자 빙고판, 학생회 임원 상태, 수령 확인 기록. 임원 문서의 `meets/{uid}`에는 만난 참가자를 기록합니다. |

학생 프로필 ID는 학번, 교사는 `t-{uid}`, 학번이 있는 학생 관리자는 `admin{등급}-{학번}`입니다. 일반 부스의 주 정산 프로필 ID는 `booth-{지도 위치 코드}`입니다. 기존 보조 정산 계정은 기존 ID를 유지하며, 거래와 예약은 UID로 연결합니다. [프로필 ID 코드](functions/bank/profile-path.js) · [부스 정산 계정 코드](functions/bank/booth-settlement.js)

### Firestore · 충전, 결제, 정산

| 경로 | 저장 내용 |
| --- | --- |
| `bank/topup/topUpOrders/{id}` | 자동 충전 신청자, 요청 포인트, 실제 송금할 고유 금액, 입금 기한, 처리 상태 |
| `bank/topup/depositEvents/{id}`, `bank/topup/collectorDevices/{id}` | 수신·수동 확인한 입금 건과 대조 결과, 입금 확인 앱의 등록 기기 정보 |
| `bank/topup/topUpOrderQueues/{id}`, `bank/topup/topUpQueueCounters/{금액}` | 고유 금액 배정을 기다리는 충전 요청과 요청 금액별 대기 순번 |
| `bank/topup/topUpUserLocks/{uid}`, `bank/topup/topupAmountLocks/{금액}` | 사용자별 진행 중인 충전 건과 고유 금액의 배정·재사용 상태 |
| `bank/checkout/orders/{orderId}` | 부스 QR 결제·일반 부스 유료 예약 주문. 상품, 수량, 금액, 부스, 만료 시각과 결제 상태를 저장합니다. |
| `bank/checkout/reservationCheckouts/{reservationId}` | 학생회 예약의 포인트 결제 상태와 예약 서버에 결제 결과를 전달한 상태 |
| `bank/ledger/transactions/{transactionId}` | 충전·결제·환불로 확정된 포인트 증감 원장. 거래 종류에 따라 금액, 당사자 UID, 처리 시각, 주문 ID와 원거래 ID를 기록합니다. |
| `bank/ledger/cancellationRequests/{transactionId}` | 원거래에 대한 취소 요청과 동의·처리 상태 |

기존 외부 상점 연동과 관련된 경로도 코드와 이전 매핑에 남아 있습니다. `bank/checkout` 아래의 `externalMerchantRequests`, `externalMerchants`, `externalCheckouts`, `externalMerchantSettlements`, `shops`는 상점 신청·연동·결제·정산 자료에 해당합니다. `bank/ledger/refundRequests`는 과거 정산 요청 경로입니다. 현재 부스 결제 취소는 위 표의 `cancellationRequests`와 `transactions`에서 확인합니다. [이전 경로 대응표](scripts/firestore/firestore-layout.json)

### Firestore · 예약과 대기 알림

| 경로 | 저장 내용 |
| --- | --- |
| `reservation/{boothId}/tickets/{ticketId}` | 일반·동아리 부스의 대기표. 예약자, 대기 번호, 온라인·현장 접수 구분, 준비·수령 상태를 저장합니다. |
| `reservation/{boothId}/customerTickets/{uid}`, `reservation/{boothId}/bookingLimits/{uid}` | 해당 사용자의 부스 대기표 연결과 중복 예약을 관리하는 상태 |
| `reservation/council/tickets/{reservationId}` | 학생회 예약의 메뉴·수량, 예약자, 결제 상태, 대기 순서와 수령 상태 |
| `reservation/council/settings/event`, `reservation/council/settings/onsiteQr` | 학생회 예약 운영 설정과 현장 QR 접수 정책 |
| `reservation/council/counters/{id}`, `reservation/council/operations/{id}` | 번호 발급 카운터와 요청 재시도 시 같은 처리를 반복하지 않도록 저장하는 작업 결과 |
| `reservation/council/bankAccess/{uid}`, `reservation/council/staffProfiles/{uid}` | 은행 계정의 예약 접근 상태와 기존 예약 운영자 프로필 |
| `reservation/council/paymentSessions/{reservationId}`, `reservation/council/pickupArchives/{reservationId}` | 예약 결제 세션과 수령 완료 후 RTDB 보관 작업. 완료된 수령 내역은 아래 RTDB의 `pickups`에서 확인합니다. |
| `reservation/_alerts/waitAlertSettings/{uid}`, `reservation/_alerts/waitPushDevices/{id}` | 사용자별 전체·부스별 알림 설정, 추가 알림 시점, 등록 기기의 푸시 구독 정보 |
| `reservation/_alerts/waitAlertProgress/{id}` | 대기표별 마지막 관측 순번과 알림 진행 상태. 하위 `waitDeliveries/{id}`는 발송 작업, 그 아래 `devices/{id}`는 기기별 처리 상태입니다. |

과거 학생회 예약·운영 이력은 `reservation/council/reservationEvents`와 `reservation/council/operationEvents`에서도 읽습니다. 이전 예약에 남은 `tickets/{reservationId}/notificationTokens`는 수령 보관 시 정리합니다. [학생회 예약 코드](functions/reservation/index.js) · [부스 대기열](functions/bank/booth-wait.js) · [푸시 처리](functions/bank/wait-alerts.js)

### Realtime Database · 감사 기록과 수령 보관

| 경로 | 저장 내용 |
| --- | --- |
| `/audit/operations/entries/{key}` | 계정·권한·부스·운영 설정의 변경과 관리자의 감사 로그 열람 이력 |
| `/audit/transactions/entries/{key}`, `/audit/reservations/entries/{key}` | 거래·충전 관련 문서의 변경과 예약 관련 변경 기록 |
| `/audit/transactions/payments/{transactionId}`, `/audit/transactions/reversals/{transactionId}` | 원장 ID로 찾는 결제·환불 감사 기록과 취소 요청·응답 결과 |
| `/audit/transactions/collector/{종류}/{id}` | 입금 확인 처리 이력. 종류는 `orders`(충전 요청), `queues`(대기), `deposits`(입금 대조), `manualConfirmations`·`reviewConfirmations`(담당자 확인)입니다. |
| `/audit/reservations/history/{eventId}`, `/audit/operations/history/{key}` | 학생회 예약 상태 전환과 운영 조치 이력 |
| `/audit/reservations/pickups/{reservationId}`, `/archivedPayments/{transactionId}` | 수령 완료 시 보관한 예약·결제·수령 시각과 처리 이력, 거래 ID로 보관된 예약을 찾는 색인 |
| `/audit/operations/externalMerchants/{uid}` | 외부 상점 연동 신청 처리 이력 |

감사 기록에는 확인 가능한 경우 처리자·대상자의 UID와 이름, 한국 시각(KST)이 함께 저장됩니다. 예전 `/paymentLogs`와 `/logs`도 과거 기록 조회에 사용됩니다. [변경 감사 코드](functions/bank/activity-audit.js) · [결제 감사 코드](functions/bank/payment-audit.js)

운영 콘솔에는 업무별 경로 안내 `info/internal/sections/{업무}`와 이전 학번 색인의 보관본 `info/internal/legacyStudentIds/{학번}`도 있습니다. 이 두 경로는 별도 운영 정리 도구가 관리합니다. 현재 학번 등록 여부는 `users/_directory/studentIds`에서 확인합니다. 예전 최상위 `settings`에는 보존한 설정이 남아 있으며, 현재 사이트가 적용하는 설정은 `info/site`에 있습니다. [업무별 경로 목록](scripts/firestore/firestore-sections.json) · [운영 정리 절차](scripts/firestore/firestore-migration.md)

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

빌드 결과는 `dist/`에 생성됩니다. 데모용 Firebase 에뮬레이터를 사용하는 백엔드 회귀 테스트는 [은행·부스 테스트](functions/test/)와 [학생회 예약 에뮬레이터 테스트](functions/reservation/test/)에 있습니다. [예약 단위 테스트](tests/reservation/)는 에뮬레이터 없이 `npm run test:reservation`으로 실행합니다. `main`에 반영되면 GitHub Actions가 웹 테스트와 빌드를 거쳐 Pages를 배포합니다.

[Functions 자동 배포](.github/workflows/deploy-functions.yml)는 PR에서 단위 테스트와 Firebase 에뮬레이터 회귀 테스트를 실행합니다. main에 함수 코드·firebase.json·워크플로 변경이 들어오거나 Actions에서 main을 직접 실행하면 테스트 통과 후 hs-bokseong에 은행·예약 Functions를 배포합니다.

배포 인증은 GitHub OIDC와 Google Cloud Workload Identity Federation을 사용합니다. 배포 계정은 github-functions-deploy이며, bank 저장소의 main 배포 워크플로에만 계정 사용을 허용합니다. JSON 비공개 키는 필요 없습니다. 워크플로는 함수 삭제 또는 새 재시도 정책에 확인이 필요하면 중단됩니다. 새 재시도 트리거는 대상 함수만 지정해 일회성으로 승인한 후 자동 배포를 다시 실행합니다. Firestore·RTDB 규칙과 인덱스는 별도로 배포합니다.
