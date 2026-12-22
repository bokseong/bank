package kr.hsbokseong.bank_collector

import android.os.Handler
import android.os.Looper
import android.provider.Settings
import com.google.firebase.functions.FirebaseFunctions
import com.google.firebase.functions.FirebaseFunctionsException
import java.util.concurrent.Executors
import android.app.Notification
import android.service.notification.NotificationListenerService
import android.service.notification.StatusBarNotification

class BankNotificationListener : NotificationListenerService() {
    // Only an attached listener may advertise connectivity. No transaction data is sent.
    private val handler = Handler(Looper.getMainLooper())
    private val signer = Executors.newSingleThreadExecutor()
    @Volatile private var connected = false
    private val pulse: Runnable = object : Runnable {
        override fun run() {
            if (!connected) return
            handler.postDelayed(this, 60_000L)
            if (!CollectorStore.pulseDue()) return
            signer.execute {
                runCatching {
                    val uid = CollectorStore.owner(applicationContext) ?: return@runCatching
                    val device = Settings.Secure.getString(contentResolver, Settings.Secure.ANDROID_ID) ?: return@runCatching
                    val at = System.currentTimeMillis()
                    val applied = CollectorStore.packageText(applicationContext)
                    // Display-only timestamp. Each deposit is still sent immediately.
                    val latest = CollectorStore.lastBankNotification(applicationContext, uid).coerceIn(0L, at)
                    val signature = CollectorKeys.sign("heartbeat-v3|$device|$uid|$at|$applied|$latest")
                    if (!connected || CollectorStore.owner(applicationContext) != uid) return@runCatching
                    val data = mapOf("deviceId" to device, "at" to at, "applied" to applied, "lastNotificationAt" to latest, "signature" to signature)
                    FirebaseFunctions.getInstance("asia-northeast3")
                        .getHttpsCallable("ingestDepositNotificationV2")
                        .call(mapOf("collectorUid" to uid, "heartbeat" to data))
                        .addOnFailureListener { error ->
                            val failure = error as? FirebaseFunctionsException
                            val permission = failure?.code == FirebaseFunctionsException.Code.PERMISSION_DENIED ||
                                failure?.code == FirebaseFunctionsException.Code.UNAUTHENTICATED
                            val reason = when ((failure?.details as? Map<*, *>)?.get("reason")) {
                                "passkey_session_invalid" -> "passkey_session_invalid"
                                "account_ineligible" -> "account_ineligible"
                                "device_ineligible" -> "device_ineligible"
                                "signature_invalid" -> "signature_invalid"
                                else -> if (permission) "permission_denied" else "connection_failed"
                            }
                            CollectorStore.recordFailure(applicationContext, uid, at, reason, permission)
                        }
                        .addOnSuccessListener { response ->
                            val reply = response.data as? Map<*, *> ?: return@addOnSuccessListener
                            if (!connected || reply["connected"] != true) return@addOnSuccessListener
                            val packages = (reply["allowedPackages"] as? List<*>)
                                ?.filterIsInstance<String>()?.sorted()?.joinToString(",") ?: return@addOnSuccessListener
                            CollectorStore.acknowledge(applicationContext, uid, at, packages)
                            if (packages != applied && connected) {
                                handler.removeCallbacks(this)
                                handler.postDelayed(this, 2500L)
                            }
                        }
                }
            }
        }
    }

    override fun onListenerConnected() {
        super.onListenerConnected()
        connected = true
        handler.removeCallbacks(pulse)
        handler.post(pulse)
    }

    override fun onListenerDisconnected() {
        connected = false
        handler.removeCallbacks(pulse)
        super.onListenerDisconnected()
    }

    override fun onDestroy() {
        connected = false
        handler.removeCallbacks(pulse)
        signer.shutdown()
        super.onDestroy()
    }

    override fun onNotificationPosted(sbn: StatusBarNotification) {
        val uid = CollectorStore.owner(this, sbn.postTime) ?: return
        if (sbn.packageName == packageName) return
        if (sbn.packageName !in CollectorStore.allowedPackages(this)) return
        val extras = sbn.notification.extras
        val text = listOf(Notification.EXTRA_TITLE, Notification.EXTRA_TEXT, Notification.EXTRA_BIG_TEXT)
            .mapNotNull { extras.getCharSequence(it)?.toString() }.distinct().joinToString(" ")
        val amount = DepositParser.amount(text) ?: return
        val key = sbn.key.trim().take(200)
        if (key.isEmpty()) return
        val event = DepositEvent(key, sbn.packageName, sbn.postTime, amount)
        CollectorStore.addEvent(this, uid, event)
        DepositUploadWorker.sendNow(applicationContext, uid, event)
    }
}
