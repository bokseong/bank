package kr.hsbokseong.bank_collector

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.work.*
import org.json.JSONObject
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.TimeUnit

internal object CollectorReleases {
    const val CHANNEL = "collector_updates"
    const val NOTICE = 1300
    const val MAX_SIZE = 160L * 1024 * 1024
    private const val REPO = "bokseong/bank"
    private val version = Regex("""v?([0-9]{1,8})\.([0-9]{1,8})\.([0-9]{1,8})""")

    fun prefs(context: Context) = context.getSharedPreferences("collector_releases", Context.MODE_PRIVATE)
    fun installed(context: Context) =
        context.packageManager.getPackageInfo(context.packageName, 0)

    fun newer(tag: String, installed: String): Boolean {
        val next = version.matchEntire(tag)?.groupValues ?: return false
        val current = version.matchEntire(installed)?.groupValues ?: return false
        for (i in 1..3) {
            val order = next[i].toInt().compareTo(current[i].toInt())
            if (order != 0) return order > 0
        }
        return false
    }

    // Only the official stable release and its fixed APK asset are eligible.
    data class Asset(val tag: String, val digest: String, val size: Long)
    fun parse(json: JSONObject, installed: String): Asset? {
        val tag = json.getString("tag_name")
        if (json.getBoolean("draft") || json.getBoolean("prerelease") || !newer(tag, installed)) return null
        val assets = json.getJSONArray("assets")
        for (i in 0 until assets.length()) {
            val file = assets.getJSONObject(i)
            if (file.optString("name") != "app-release.apk" || file.optString("state") != "uploaded") continue
            val digest = file.optString("digest")
            val size = file.optLong("size")
            if (size in 1L..MAX_SIZE && digest.matches(Regex("sha256:[a-f0-9]{64}"))) {
                return Asset(tag, digest.substringAfter(':'), size)
            }
        }
        return null
    }

    fun latest(context: Context): Asset? = read("https://api.github.com/repos/$REPO/releases/latest") { stream ->
        val data = stream.bufferedReader().use { it.readText() }
        parse(JSONObject(data), installed(context).versionName.orEmpty())
    }

    fun download(asset: Asset, consume: (InputStream) -> Unit) {
        require(version.matches(asset.tag))
        read("https://github.com/$REPO/releases/download/${asset.tag}/app-release.apk", consume)
    }

    private fun <T> read(address: String, consume: (InputStream) -> T): T {
        var url = URL(address)
        repeat(5) {
            require(url.protocol == "https" && url.host in setOf("api.github.com", "github.com",
                "release-assets.githubusercontent.com", "objects.githubusercontent.com"))
            val connection = url.openConnection() as HttpURLConnection
            try {
                connection.instanceFollowRedirects = false
                connection.connectTimeout = 12000
                connection.readTimeout = 30000
                connection.setRequestProperty("User-Agent", "Bokseong-Deposit-Collector")
                when (connection.responseCode) {
                    200 -> return connection.inputStream.use(consume)
                    301, 302, 303, 307, 308 -> url = URL(url, connection.getHeaderField("Location"))
                    else -> throw java.io.IOException("HTTP ${connection.responseCode}")
                }
            } finally { connection.disconnect() }
        }
        throw java.io.IOException("Too many redirects")
    }

    fun schedule(context: Context) {
        val manager = WorkManager.getInstance(context)
        val network = Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build()
        manager.enqueueUniquePeriodicWork("collector-version-hourly", ExistingPeriodicWorkPolicy.KEEP,
            PeriodicWorkRequestBuilder<ReleaseCheckWorker>(1, TimeUnit.HOURS)
                .setInitialDelay(1, TimeUnit.HOURS).setConstraints(network).build())
        if (System.currentTimeMillis() - prefs(context).getLong("checked", 0) >= 15 * 60000L) {
            manager.enqueueUniqueWork("collector-version-now", ExistingWorkPolicy.KEEP,
                OneTimeWorkRequestBuilder<ReleaseCheckWorker>()
                    // Avoid competing with Flutter and App Check during cold start.
                    .setInitialDelay(45, TimeUnit.SECONDS).setConstraints(network).build())
        }
    }

    fun updateIntent(context: Context, tag: String) =
        Intent(context, CollectorUpdateActivity::class.java).putExtra("tag", tag)

    fun notify(context: Context, tag: String): Boolean {
        if (Build.VERSION.SDK_INT >= 33 && context.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS)
            != PackageManager.PERMISSION_GRANTED) return false
        val manager = context.getSystemService(NotificationManager::class.java)
        if (!manager.areNotificationsEnabled()) return false
        if (Build.VERSION.SDK_INT >= 26) {
            manager.createNotificationChannel(NotificationChannel(CHANNEL, "앱 업데이트", NotificationManager.IMPORTANCE_DEFAULT))
        }
        val target = PendingIntent.getActivity(context, NOTICE, updateIntent(context, tag),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
        val notification = NotificationCompat.Builder(context, CHANNEL)
            .setSmallIcon(android.R.drawable.stat_sys_download_done)
            .setContentTitle("입금 확인 앱 $tag 업데이트")
            .setContentText("업데이트하기를 누르면 새 APK를 내려받고 설치 화면을 엽니다.")
            .setContentIntent(target).setAutoCancel(true).setOnlyAlertOnce(true)
            .addAction(android.R.drawable.stat_sys_download, "업데이트하기", target).build()
        manager.notify(NOTICE, notification)
        return true
    }
}

class ReleaseCheckWorker(context: Context, params: WorkerParameters) : Worker(context, params) {
    override fun doWork(): Result {
        val prefs = CollectorReleases.prefs(applicationContext)
        return try {
            val asset = CollectorReleases.latest(applicationContext)
            val tag = asset?.tag.orEmpty()
            if (tag.isEmpty()) {
                applicationContext.getSystemService(NotificationManager::class.java).cancel(CollectorReleases.NOTICE)
            } else if (prefs.getString("notified", "") != tag ||
                System.currentTimeMillis() - prefs.getLong("notifiedAt", 0) >= TimeUnit.DAYS.toMillis(1)) {
                if (CollectorReleases.notify(applicationContext, tag)) {
                    prefs.edit().putString("notified", tag).putLong("notifiedAt", System.currentTimeMillis()).apply()
                }
            }
            prefs.edit().putString("available", tag).putLong("checked", System.currentTimeMillis()).apply()
            Result.success()
        } catch (_: Exception) {
            if (runAttemptCount < 2) Result.retry() else Result.failure()
        }
    }
}
