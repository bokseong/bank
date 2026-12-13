package kr.hsbokseong.bank_collector

import android.app.Notification
import android.service.notification.NotificationListenerService
import android.service.notification.StatusBarNotification

class BankNotificationListener : NotificationListenerService() {
    override fun onNotificationPosted(sbn: StatusBarNotification) {
        val uid = CollectorStore.owner(this, sbn.postTime) ?: return
        if (sbn.packageName == packageName) return
        if (!CollectorStore.allowAllBanks(this) && sbn.packageName !in CollectorStore.allowedPackages(this)) return
        val extras = sbn.notification.extras
        val text = listOf(Notification.EXTRA_TITLE, Notification.EXTRA_TEXT, Notification.EXTRA_BIG_TEXT)
            .mapNotNull { extras.getCharSequence(it)?.toString() }.distinct().joinToString(" ")
        val amount = DepositParser.amount(text) ?: return
        val key = sbn.key.trim().take(200)
        if (key.isEmpty()) return
        val event = DepositEvent(key, sbn.packageName, sbn.postTime, amount, DepositParser.sender(text))
        CollectorStore.addEvent(this, uid, event)
        DepositUploadWorker.sendNow(applicationContext, uid, event)
    }
}
