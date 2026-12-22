package kr.hsbokseong.bank_collector

import androidx.credentials.*
import androidx.lifecycle.lifecycleScope
import kotlinx.coroutines.launch
import android.content.ComponentName
import android.content.Intent
import android.provider.Settings
import java.util.UUID
import io.flutter.embedding.android.FlutterActivity
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.MethodChannel

class MainActivity : FlutterActivity() {
    private val channelName = "kr.hsbokseong.bankcollector/notifications"

    private val keyTasks = java.util.concurrent.Executors.newSingleThreadExecutor()
    override fun onDestroy() {
        keyTasks.shutdown()
        super.onDestroy()
    }

    private val releases by lazy { CollectorReleases.prefs(this) }
    private var shownTag = ""
    private var resumed = false
    private val onRelease = android.content.SharedPreferences.OnSharedPreferenceChangeListener { _, key ->
        if (key == "available") showAvailableUpdate()
    }

    override fun onResume() {
        super.onResume()
        resumed = true
        releases.registerOnSharedPreferenceChangeListener(onRelease)
        if (android.os.Build.VERSION.SDK_INT >= 33 &&
            checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS) != android.content.pm.PackageManager.PERMISSION_GRANTED &&
            !releases.getBoolean("permissionAsked", false)) {
            releases.edit().putBoolean("permissionAsked", true).apply()
            requestPermissions(arrayOf(android.Manifest.permission.POST_NOTIFICATIONS), 1300)
        }
        CollectorReleases.schedule(applicationContext)
        showAvailableUpdate()
    }

    override fun onPause() {
        resumed = false
        releases.unregisterOnSharedPreferenceChangeListener(onRelease)
        super.onPause()
    }

    private fun showAvailableUpdate() {
        val tag = releases.getString("available", "").orEmpty()
        if (!resumed || isFinishing || isDestroyed || shownTag == tag ||
            !CollectorReleases.newer(tag, CollectorReleases.installed(this).versionName.orEmpty())) return
        shownTag = tag
        android.app.AlertDialog.Builder(this).setTitle("입금 확인 앱 업데이트")
            .setMessage("$tag 버전이 있습니다. 업데이트하면 Android 설치 화면이 열립니다.")
            .setPositiveButton("업데이트하기") { _, _ -> startActivity(CollectorReleases.updateIntent(this, tag)) }
            .setNegativeButton("나중에", null).show()
    }

    override fun configureFlutterEngine(flutterEngine: FlutterEngine) {
        super.configureFlutterEngine(flutterEngine)
        MethodChannel(flutterEngine.dartExecutor.binaryMessenger, channelName).setMethodCallHandler { call, result ->
            if (call.method == "passkey") {
                lifecycleScope.launch {
                    try {
                        val manager = CredentialManager.create(this@MainActivity)
                        val json = requireNotNull(call.argument<String>("options"))
                        if (call.argument<Boolean>("register") == true) {
                            val answer = manager.createCredential(this@MainActivity,
                                CreatePublicKeyCredentialRequest(requestJson = json)) as CreatePublicKeyCredentialResponse
                            result.success(answer.registrationResponseJson)
                        } else {
                            val answer = manager.getCredential(this@MainActivity,
                                GetCredentialRequest(listOf(GetPublicKeyCredentialOption(requestJson = json))))
                            result.success((answer.credential as PublicKeyCredential).authenticationResponseJson)
                        }
                    } catch (_: Exception) {
                        result.error("passkey-unavailable", "패스키 인증을 완료하지 못했습니다.", null)
                    }
                }
                return@setMethodCallHandler
            }
            // This check runs before sign-in. Collector operations below
            // still require the registered owner and an authenticated session.
            if (call.method == "checkPasswordExposure") {
                val email = call.argument<String>("email").orEmpty().trim()
                val password = call.argument<String>("password").orEmpty()
                try {
                    checkPassword(email, password, keyTasks).whenComplete { leaked, error ->
                        if (error == null) result.success(leaked)
                        else result.error("check-unavailable", null, null)
                    }
                } catch (_: Exception) {
                    result.error("check-unavailable", null, null)
                }
                return@setMethodCallHandler
            }
            if (call.method == "setCollectorSession") {
                CollectorStore.bind(this, call.arguments as? String)
                result.success(null)
                return@setMethodCallHandler
            }
            val owner = CollectorStore.owner(this)
            if (call.method != "status" && owner == null) {
                result.error("permission-denied", "등록된 1급 관리자와 입금 확인 담당자만 사용할 수 있습니다.", null)
                return@setMethodCallHandler
            }
            when (call.method) {
                "status" -> keyTasks.execute {
                    try {
                        result.success(mapOf("notificationAccess" to hasNotificationAccess(),
                            "rejectReason" to owner?.let { CollectorStore.rejectReason(this) },
                            "signalAt" to CollectorStore.signalAt(this),
                            "deviceId" to Settings.Secure.getString(contentResolver, Settings.Secure.ANDROID_ID).orEmpty(),
                            "publicKeySpki" to CollectorKeys.publicKeySpki(),
                            "packages" to CollectorStore.packageText(this)))
                    } catch (_: Exception) {
                        result.error("device-key", "기기 키를 확인하지 못했습니다.", null)
                    }
                }
                "events" -> result.success(CollectorStore.events(this, requireNotNull(owner)))
                "removeEvent" -> { val args = call.arguments as Map<*, *>
                    CollectorStore.removeEvent(this, requireNotNull(owner), args["notificationKey"] as String, (args["receivedAt"] as Number).toLong(),
                        (args["amount"] as Number).toLong()); result.success(null) }
                "signEvent" -> {
                    val event = call.arguments as? Map<*, *> ?: emptyMap<Any, Any>()
                    if (event["collectorUid"] != owner) {
                        result.error("permission-denied", "로그인 계정이 변경되었습니다.", null)
                        return@setMethodCallHandler
                    }
                    val nonce = UUID.randomUUID().toString().replace("-", "")
                    val canonical = listOf(
                        Settings.Secure.getString(contentResolver, Settings.Secure.ANDROID_ID).orEmpty(),
                        event["notificationKey"].toString().trim().take(200), event["sourcePackage"].toString().trim().take(160),
                        event["receivedAt"].toString(), event["amount"].toString(),
                        "", nonce,
                    ).joinToString("|")
                    keyTasks.execute {
                        try {
                            check(CollectorStore.owner(this) == owner)
                            result.success(mapOf("nonce" to nonce, "signature" to CollectorKeys.sign(canonical)))
                        } catch (_: Exception) {
                            result.error("device-signature", "기기 서명을 생성하지 못했습니다.", null)
                        }
                    }
                }
                "clearEvents" -> { CollectorStore.clearEvents(this, requireNotNull(owner)); result.success(null) }
                "openNotificationAccessSettings" -> { startActivity(Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS)); result.success(null) }
                else -> result.notImplemented()
            }
        }
    }

    private fun hasNotificationAccess(): Boolean {
        val enabled = Settings.Secure.getString(contentResolver, "enabled_notification_listeners").orEmpty()
        return enabled.split(':').contains(ComponentName(this, BankNotificationListener::class.java).flattenToString())
    }
}
