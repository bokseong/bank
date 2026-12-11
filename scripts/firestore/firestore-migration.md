# Firestore 운영 데이터 이전

운영 데이터는 (default) 데이터베이스에 있다. Firebase 콘솔에서 `info → internal → sections`를 열면 사용자와 잔액, 충전, 결제와 정산, 예약, 부스, 빙고의 여섯 안내 문서를 볼 수 있다. 각 문서의 `links`에 업무별 콘솔 주소가 있고 `collections`와 `documents`에는 실제 경로가 있다.

| 영역 | 문서 예시 | 용도 |
| --- | --- | --- |
| users | users/{profileId} | 프로필, 권한, 개인 현재 잔액 |
| bank | bank/ledger/transactions/{id} | 거래 원장. checkout은 주문, topup은 충전 처리 |
| reservation | reservation/{boothId}/tickets/{id} | 부스별 예약. council은 학생회 예약, _alerts는 알림 |
| info | info/site, info/booths/items/{boothId} | 사이트 설정과 부스 기본 정보 |
| bingo | bingo/state/boards/{uid} | 참가자 빙고판과 행사 진행 상태 |

학번 색인은 users/_directory 아래에 있다. 예약과 결제의 연결에 쓰는 기존 문서 ID를 보존한다. 세부 대응표는 scripts/firestore/firestore-layout.json과 scripts/firestore/migrate-firestore.mjs의 destination 함수에 있다. RTDB 감사 기록은 이전 대상에서 제외한다.

## 운영 콘솔의 업무별 안내 갱신

`scripts/firestore/firestore-sections.json`을 기준으로 안내 문서를 갱신한다. 사용자 목록과 거래 원장은 원래 경로에서 조회한다. 문서 ID와 접근 권한은 기존 코드를 따른다.

```powershell
node scripts/firestore/organize-firestore.mjs --project hs-bokseong --cli-auth
node scripts/firestore/organize-firestore.mjs --project hs-bokseong --cli-auth --apply
```

첫 명령은 변경 예정인 안내와 예전 최상위 색인의 개수만 출력한다. 두 번째 명령은 안내만 적용한다. 안내의 재점검 결과는 `changed: []`여야 한다.

중복 학번 사본의 정리까지 승인한 경우에만 두 번째 명령에 `--archive-student-copies <planHash>`를 추가한다. 도구는 현재 색인과 내용이 일치하고 하위 컬렉션이 없는 최상위 사본만 대상으로 삼는다. 보관 경로 `info/internal/legacyStudentIds/{학번}`에 원본을 복사하고 예전 위치에서 제거하는 작업은 한 트랜잭션으로 처리한다. 적용 후 보관본과 현재 색인을 다시 대조한다. 내용이 다른 사본이나 예전 사이트 설정은 개별 검토 대상으로 남긴다.

## 초기 통합 이전 절차 (이전 reservation DB가 있는 환경용)

1. 운영 전에 격리된 환경에서 이전을 연습한다. 운영에서는 대상 프로젝트에 읽기·생성 권한이 있는 Application Default Credentials를 사용한다. 현재 Firebase CLI 계정을 쓰려면 각 실행에 --cli-auth 옵션을 붙인다. 인증 정보는 메모리에서만 사용한다.
2. 두 원본 Firestore 데이터베이스를 백업하고 복구 가능 여부를 확인한다. 운영 점검 시간에 웹, 앱, 예약·입금 수집기, 예약된 함수 등 쓰기 경로를 중지하고 처리 중인 요청을 마친다. Admin SDK를 쓰는 함수는 클라이언트 보안 규칙의 영향을 받지 않는다.
3. 이전용 문서 생성이 실거래로 처리되지 않도록 기존 감사·결제·알림 트리거의 중지와 대기 이벤트 소진을 확인한다. 새 트리거는 복사 이후에 활성화한다. 읽기 전용 계획을 실행한다.

   ```powershell
   node scripts/firestore/migrate-firestore.mjs --project hs-bokseong
   ```

4. 출력된 컬렉션별 수량을 확인하고 방금 출력된 fingerprint로 실행한다.

   ```powershell
   node scripts/firestore/migrate-firestore.mjs --project hs-bokseong --apply <fingerprint>
   node scripts/firestore/migrate-firestore.mjs --project hs-bokseong --verify
   ```

   꺾쇠까지 실제 값으로 바꾼다. 충돌, 미지원 경로·참조, 원본 변경은 수동 확인 대상이다. 중간에 실패한 경우 쓰기 중지를 유지하고 원인을 해결한 뒤 계획을 다시 생성한다. 사용자 문서는 제자리에 두고 나머지는 없는 문서만 생성한다. 이 도구는 원본을 삭제하지 않는다.

5. 운영 Functions의 새 인스턴스는 info/internal 문서의 layoutReady가 true일 때 요청을 처리한다. 이 문서는 서버 관리용이다. 이전 경로를 사용하는 함수의 실행이 끝나고 복사와 --verify, 새 인덱스 및 트리거 검증이 완료된 다음에만 서버 자격으로 layoutReady를 true로 설정한다. 기존 인스턴스는 성공한 확인을 캐시하므로 이 필드를 이후 점검용 스위치로 사용하지 않는다. 새 인덱스 준비 상태를 확인하고 규칙, 두 Functions 코드베이스, 웹을 같은 점검 시간에 전환한다. 기존 이름 있는 DB의 클라이언트 접근을 차단하고 이전 트리거가 남지 않았는지 확인한다. main 병합은 GitHub Pages 배포를 시작한다. 운영 재개 전 관리자·사용자 화면의 잔액, 원장, 부스 상품, 예약과 감사 로그를 대조한다.
6. 쓰기 재개 전 문제가 생기면 이전 버전의 규칙·함수·웹을 복구한 후 원본 경로를 사용한다. 재개 후 되돌릴 때는 새 거래·예약을 먼저 대조·반영한다. 원본만 다시 연결하면 전환 이후 거래가 누락될 수 있다.

### 사용자 프로필 문서 ID 이전

사용자 UID는 거래·예약의 소유자 식별자로 유지한다. 학생은 학번, 교사는 `t-{UID}`, 학생 관리자는 `admin{등급}-{학번}`을 사용한다. 숫자 학번이 없는 기존 관리자는 등급 뒤에 UID를 사용한다. 일반 부스의 주 정산 문서는 `booth-{지도 위치 코드}`를 사용한다. 교실은 층·건물·학년·반, 교실 외 공간은 층·건물·서쪽 순번(0부터)이다. 건물 번호는 본관 1, 후관 2, 복성관 3이다. 기존 보조 정산 계정과 학생회 예약 전용 계정은 기존 ID를 유지한다.

호환되는 프런트엔드·Functions·Firestore 규칙을 적용한 뒤, 쓰기를 중지한 점검 시간에 `node scripts/firestore/migrate-profile-ids.mjs PROJECT_ID`로 충돌과 변경 수를 확인한다. `--apply`를 붙이면 계정별 트랜잭션으로 이동한다. 같은 명령을 다시 실행해 변경 수가 0인지 확인한다.
