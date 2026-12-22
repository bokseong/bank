package kr.hsbokseong.bank_collector

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject

object CollectorStore {
    private const val file = "collector_settings"
    // Never inherit a locally edited allowlist or the old all-apps preference.
    private const val packagesKey = "server_bank_packages"
    private const val eventsKey = "deposit_events"
    private const val maxEvents = 30

    private var skippedPulses = 0
    private var lastResult = 0L
    private var denied = false

    @Synchronized fun pulseDue(): Boolean {
        if (skippedPulses == 0) return true
        skippedPulses--
        return false
    }

    @Synchronized fun recordFailure(context: Context, uid: String, at: Long, reason: String, permission: Boolean) {
        if (owner(context, at) != uid || at <= lastResult) return
        lastResult = at
        // The listener still checks every minute so a new account need not wait.
        skippedPulses = if (permission && denied) 9 else 0
        denied = permission
        preferences(context).edit().putString("rejectReason", reason).apply()
    }

    fun rejectReason(context: Context) = preferences(context).getString("rejectReason", null)

    private fun signedInUid() = com.google.firebase.auth.FirebaseAuth.getInstance().currentUser?.uid

    @Synchronized fun bind(context: Context, uid: String?) {
        val prefs = preferences(context)
        val owner = uid?.takeIf { it.isNotBlank() && it == signedInUid() }
        if (owner == prefs.getString("collectorUid", null)) return
        skippedPulses = 0
        lastResult = 0L
        denied = false
        prefs.edit().remove("rejectReason").remove("signalAt").remove("lastBankNotificationAt").remove(packagesKey).putString("collectorUid", owner)
            .putLong("collectorSince", System.currentTimeMillis()).apply()
    }

    @Synchronized fun owner(context: Context, postedAt: Long = Long.MAX_VALUE): String? {
        val prefs = preferences(context)
        val uid = prefs.getString("collectorUid", null) ?: return null
        if (uid != signedInUid() || postedAt < prefs.getLong("collectorSince", Long.MAX_VALUE)) return null
        return uid
    }

    @Synchronized fun acknowledge(context: Context, uid: String, at: Long, packages: String) {
        if (owner(context, at) != uid || at <= lastResult || at <= signalAt(context)) return
        lastResult = at
        skippedPulses = 0
        denied = false
        preferences(context).edit().remove("rejectReason").putLong("signalAt", at).putString(packagesKey, packages).apply()
    }

    fun signalAt(context: Context): Long = preferences(context).getLong("signalAt", 0L)

    fun allowedPackages(context: Context): Set<String> = preferences(context).getString(packagesKey, "").orEmpty().split(',').map { it.trim() }.filter { it.isNotEmpty() }.toSet()
    fun packageText(context: Context): String = preferences(context).getString(packagesKey, "").orEmpty()

    @Synchronized fun lastBankNotification(context: Context, uid: String): Long =
        if (owner(context) == uid) preferences(context).getLong("lastBankNotificationAt", 0L) else 0L

    @Synchronized fun addEvent(context: Context, uid: String, event: DepositEvent) {
        val existing = readJson(context, uid)
        val updated = JSONArray().put(event.toJson())
        for (index in 0 until existing.length()) {
            val item = existing.optJSONObject(index) ?: continue
            val same = item.optString("notificationKey") == event.notificationKey &&
                item.optLong("receivedAt") == event.receivedAt && item.optLong("amount") == event.amount
            if (!same && updated.length() < maxEvents) updated.put(item)
        }
        val write = preferences(context).edit().putString("$eventsKey:$uid", updated.toString())
        if (owner(context, event.receivedAt) == uid && event.receivedAt > lastBankNotification(context, uid))
            write.putLong("lastBankNotificationAt", event.receivedAt)
        write.apply()
    }
    fun events(context: Context, uid: String): List<Map<String, Any>> {
        val saved = readJson(context, uid)
        return (0 until saved.length()).mapNotNull { index -> saved.optJSONObject(index)?.let { event ->
            mapOf(
                "notificationKey" to event.optString("notificationKey"),
                "receivedAt" to event.optLong("receivedAt"),
                "sourcePackage" to event.optString("sourcePackage"),
                "amount" to event.optLong("amount"),
            )
        } }
    }
    @Synchronized fun removeEvent(context: Context, uid: String, notificationKey: String, receivedAt: Long, amount: Long) {
        val existing = readJson(context, uid)
        val updated = JSONArray()
        for (index in 0 until existing.length()) {
            val item = existing.optJSONObject(index) ?: continue
            if (item.optString("notificationKey") != notificationKey || item.optLong("receivedAt") != receivedAt || item.optLong("amount") != amount) updated.put(item)
        }
        preferences(context).edit().putString("$eventsKey:$uid", updated.toString()).apply()
    }
    @Synchronized fun clearEvents(context: Context, uid: String) { preferences(context).edit().remove("$eventsKey:$uid").apply() }
    private fun preferences(context: Context) = context.getSharedPreferences(file, Context.MODE_PRIVATE)
    private fun readJson(context: Context, uid: String): JSONArray = try {
        JSONArray(preferences(context).getString("$eventsKey:$uid", "[]")).also { items ->
            // Never carry forward labels from pending events saved by older versions.
            for (i in 0 until items.length()) items.optJSONObject(i)?.remove("senderName")
        }
    } catch (_: Exception) { JSONArray() }
}

data class DepositEvent(val notificationKey: String, val sourcePackage: String, val receivedAt: Long, val amount: Long) {
    fun toJson() = JSONObject().put("notificationKey", notificationKey).put("sourcePackage", sourcePackage).put("receivedAt", receivedAt).put("amount", amount)
}
