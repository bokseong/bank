package kr.hsbokseong.bankcollector

import android.app.Application
import com.google.firebase.FirebaseApp
import com.google.firebase.appcheck.FirebaseAppCheck
import com.google.firebase.appcheck.recaptcha.RecaptchaAppCheckProviderFactory

class CollectorApplication : Application() {
  override fun onCreate() {
    super.onCreate()
    FirebaseApp.initializeApp(this)
    // Android용 Fraud Defense(reCAPTCHA Enterprise) 사이트 키다. 사이트 키는
    // 클라이언트 공개 식별자이며, 비밀키나 서비스 계정 키가 아니다.
    FirebaseAppCheck.getInstance().installAppCheckProviderFactory(
      RecaptchaAppCheckProviderFactory.getInstance("6LfQHTAuAAAAAI-TppGXtjKhb1x55_A0PKvg4CJJ")
    )
  }
}
