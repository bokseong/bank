plugins { id("com.android.application"); id("org.jetbrains.kotlin.android"); id("com.google.gms.google-services") }

android { namespace = "kr.hsbokseong.bankcollector"; compileSdk = 35; buildToolsVersion = "36.0.0"
  // Firebase Console과 google-services.json에 등록된 실제 Android application ID.
  defaultConfig { applicationId = "kr.hsbokseong.bank_collector"; minSdk = 26; targetSdk = 35; versionCode = 1; versionName = "1.0.0" }
}
dependencies {
  // Fraud Defense(reCAPTCHA Enterprise) App Check requires Firebase Android
  // BoM 34.17.0 or newer. Keep the provider aligned with the Firebase
  // Console registration for kr.hsbokseong.bank_collector.
  implementation(platform("com.google.firebase:firebase-bom:35.2.0"))
  implementation("com.google.firebase:firebase-auth")
  implementation("com.google.firebase:firebase-functions")
  implementation("com.google.firebase:firebase-appcheck-recaptcha")
  implementation("androidx.core:core-ktx:1.15.0")
  implementation("androidx.appcompat:appcompat:1.7.0")
  implementation("androidx.work:work-runtime-ktx:2.10.0")
}
