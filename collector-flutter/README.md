# 복성고 입금 확인 앱

GitHub Release의 `app-release.apk`를 만드는 Flutter 프로젝트입니다. `collector-android`는 별도 Android 구현입니다. 기존 사용자의 업데이트와 기기 등록을 유지하기 위해 Flutter 앱의 패키지명, Android Keystore 별칭, 업데이트 확인 로직을 유지합니다.

## 빌드 준비

- Flutter 3.50.0, Dart 3.14.0, Android SDK 36 및 Gradle 9.5.0을 사용했습니다.
- 로컬에서 Gradle wrapper 실행 파일을 준비합니다. Android용 Firebase 앱의 `android/app/google-services.json`과 `lib/firebase_options.dart`를 프로젝트에 맞게 준비합니다. Dart 파일은 `DefaultFirebaseOptions.currentPlatform`을 제공해야 합니다.
- 일반 개발 빌드와 배포용 서명은 분리해 관리하세요. 기존 앱 위에 설치하려면 배포본과 같은 서명 인증서가 필요합니다. 개인 키와 로컬 설정은 커밋하지 않습니다.

```powershell
flutter pub get
flutter test
flutter build apk --release
```

버전은 `pubspec.yaml`의 `version`에서 관리합니다. 배포 전에는 패키지명, 버전 코드 증가, 기존 인증서와의 일치, 이전 버전 위에 설치되는지 확인합니다.

## 입금 처리

- `DepositParser.kt`는 입금·받음 표시와 붙어 있는 1~20,000원 금액만 읽습니다. 서로 다른 입금액이 한 알림에서 감지되면 자동 전송하지 않습니다.
- `DepositUploadWorker.kt`는 기기 서명이 포함된 이벤트를 즉시 전송하고 통신 장애가 발생하면 WorkManager로 재시도합니다. 실제 충전 여부는 서버가 판단합니다.
- `android/app/src/test/kotlin/DepositParserTest.kt`는 Android 기기 없이 실행할 수 있는 JVM 테스트입니다. `DepositParser.kt`와 함께 Kotlin으로 컴파일한 뒤 `DepositParserTestKt`를 실행합니다.
