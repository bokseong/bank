# 복성고 입금 확인 앱

GitHub Release의 `app-release.apk`를 만드는 Flutter 프로젝트입니다. `collector-android`는 별도 Android 구현입니다.

## v1.3.6 서명 전환

v1.3.5의 디버그 서명에서 전용 배포 서명으로 전환합니다. 처음 전환할 때는 기존 앱 위에 설치할 수 없습니다.

1. 담당자가 미전송 입금과 보류 건을 대조하고 대체 수집기 연결을 확인한 뒤 기존 기기 등록을 해제합니다.
2. 기존 앱을 삭제하고 검증한 새 APK를 설치합니다. 삭제하면 기존 기기 키와 전송 대기 데이터가 사라질 수 있습니다.
3. 알림 접근 권한과 은행 앱 선택을 확인합니다. 1급 관리자가 새 기기 ID와 공개키를 등록하고 연결 상태를 확인합니다.
4. 다음 버전부터 동일한 배포 키를 사용합니다. 별도 보안 저장소에 키와 복구용 암호를 백업합니다. Windows의 DPAPI 파일은 다른 계정이나 PC에서 복호화되지 않을 수 있습니다.

공개 전에 Firebase에 새 배포 인증서의 SHA-1과 SHA-256을 등록하고 Android 앱 인증을 시험하세요. 패스키 연동에는 `collector-flutter/assetlinks.json`의 항목을 [도메인 루트](https://bokseong.github.io/.well-known/assetlinks.json)에 병합해야 합니다. 기존 항목을 보존하고 리디렉션 없이 JSON으로 응답하는지 확인하세요. `/bank/` 아래에만 게시하면 연결되지 않습니다.

## 빌드 준비

- Flutter 3.50.0, Dart 3.14.0, Android SDK 36 및 Gradle 9.5.0을 사용했습니다.
- 로컬에서 Gradle wrapper 실행 파일을 준비합니다. Android용 Firebase 앱의 `android/app/google-services.json`과 `lib/firebase_options.dart`를 프로젝트에 맞게 준비합니다. Dart 파일은 `DefaultFirebaseOptions.currentPlatform`을 제공해야 합니다.
- 일반 개발 빌드와 배포용 서명은 분리해 관리하세요. 기존 앱 위에 설치하려면 배포본과 같은 서명 인증서가 필요합니다. 개인 키와 로컬 설정은 커밋하지 않습니다.

```powershell
flutter pub get
flutter test
$dir = Join-Path $env:LOCALAPPDATA 'BokseongPay\signing'
$env:COLLECTOR_STORE_FILE = Join-Path $dir 'collector-release.p12'
$secure = ConvertTo-SecureString -String ((Get-Content -LiteralPath (Join-Path $dir 'collector-release.dpapi') -Raw).Trim())
try {
    $env:COLLECTOR_STORE_PASSWORD = [Net.NetworkCredential]::new('', $secure).Password
    flutter build apk --release
} finally {
    $env:COLLECTOR_STORE_PASSWORD = $null
    $secure.Dispose()
}
```

버전은 `pubspec.yaml`의 `version`에서 관리합니다. 배포 전에는 패키지명, 버전 코드 증가, 배포 인증서 일치를 확인합니다. 키가 없거나 인증서가 다르면 배포 빌드가 중단됩니다.

## 입금 처리

- `DepositParser.kt`는 입금·받음 표시와 붙어 있는 1~20,000원 금액만 읽습니다. 서로 다른 입금액이 한 알림에서 감지되면 자동 전송하지 않습니다.
- `DepositUploadWorker.kt`는 기기 서명이 포함된 이벤트를 즉시 전송하고 통신 장애가 발생하면 WorkManager로 재시도합니다. 실제 충전 여부는 서버가 판단합니다.
- `android/app/src/test/kotlin/DepositParserTest.kt`는 Android 기기 없이 실행할 수 있는 JVM 테스트입니다. `DepositParser.kt`와 함께 Kotlin으로 컴파일한 뒤 `DepositParserTestKt`를 실행합니다.
