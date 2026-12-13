package kr.hsbokseong.bank_collector

import android.app.Application
import com.google.firebase.appcheck.FirebaseAppCheck
import com.google.firebase.appcheck.recaptcha.RecaptchaAppCheckProviderFactory

class CollectorApplication : Application() {
    override fun onCreate() {
        super.onCreate()
        FirebaseAppCheck.getInstance().installAppCheckProviderFactory(
            RecaptchaAppCheckProviderFactory.getInstance("6LfQHTAuAAAAAI-TppGXtjKhb1x55_A0PKvg4CJJ"))
    }
}
