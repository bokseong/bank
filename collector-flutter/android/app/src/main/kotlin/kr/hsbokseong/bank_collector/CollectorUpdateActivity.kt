package kr.hsbokseong.bank_collector

import android.app.Activity
import android.app.AlertDialog
import android.content.Intent
import android.content.pm.PackageInfo
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import android.widget.ProgressBar
import androidx.core.content.FileProvider
import java.io.File
import java.security.MessageDigest

class CollectorUpdateActivity : Activity() {
    private var task: Thread? = null
    private var permissionRequested = false
    private var saved: File? = null
    private var installerOpened = false
    private var resumed = false
    private lateinit var dialog: AlertDialog

    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        val progress = ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal).apply {
            isIndeterminate = true
            setPadding(48, 24, 48, 24)
        }
        dialog = AlertDialog.Builder(this).setTitle("입금 확인 앱 업데이트")
            .setMessage("최신 버전을 확인하고 있습니다.").setView(progress)
            .setNegativeButton("취소") { _, _ -> finish() }.setOnCancelListener { finish() }.show()
        val tag = intent.getStringExtra("tag").orEmpty()
        task = Thread {
            var temp: File? = null
            try {
                val asset = CollectorReleases.latest(this)
                if (asset == null || asset.tag != tag) {
                    runOnUiThread { errorMessage("버전 정보가 변경되었습니다. 앱을 다시 열어 확인해 주세요.") }
                    return@Thread
                }
                val directory = File(cacheDir, "verified-updates").apply { mkdirs() }
                val file = File.createTempFile("download-", ".part", directory)
                temp = file
                val hash = MessageDigest.getInstance("SHA-256")
                var received = 0L
                var percent = -1
                CollectorReleases.download(asset) { input ->
                    file.outputStream().use { output ->
                        val buffer = ByteArray(65536)
                        while (true) {
                            if (Thread.currentThread().isInterrupted) throw InterruptedException()
                            val count = input.read(buffer)
                            if (count < 0) break
                            received += count
                            check(received <= asset.size)
                            output.write(buffer, 0, count)
                            hash.update(buffer, 0, count)
                            val next = (received * 100 / asset.size).toInt()
                            if (percent != next) {
                                percent = next
                                runOnUiThread {
                                    if (!isFinishing && !isDestroyed) {
                                        progress.isIndeterminate = false
                                        progress.progress = next
                                        dialog.setMessage(if (next == 100) "서명을 확인하고 있습니다." else "$tag 다운로드 중 · $next%")
                                    }
                                }
                            }
                        }
                    }
                }
                check(received == asset.size && hash.digest().joinToString("") { "%02x".format(it) } == asset.digest)
                val apk = File(directory, "collector-$tag.apk")
                check(file.renameTo(apk))
                if (!verified(apk, tag)) {
                    apk.delete()
                    throw SecurityException("Invalid APK")
                }
                runOnUiThread {
                    if (!isFinishing && !isDestroyed) {
                        saved = apk
                        if (resumed) install(apk)
                    }
                }
            } catch (_: Exception) {
                runOnUiThread { errorMessage("새 버전을 내려받거나 검증하지 못했습니다. 네트워크와 저장 공간을 확인한 뒤 다시 시도해 주세요.") }
            } finally { temp?.delete() }
        }.also { it.start() }
    }

    @Suppress("DEPRECATION")
    private fun verified(file: File, tag: String): Boolean {
        val flags = if (Build.VERSION.SDK_INT >= 28) PackageManager.GET_SIGNING_CERTIFICATES else PackageManager.GET_SIGNATURES
        val candidate = packageManager.getPackageArchiveInfo(file.path, flags) ?: return false
        val current = packageManager.getPackageInfo(packageName, flags)
        fun code(info: PackageInfo) = if (Build.VERSION.SDK_INT >= 28) info.longVersionCode else info.versionCode.toLong()
        fun signers(info: PackageInfo) = if (Build.VERSION.SDK_INT >= 28)
            info.signingInfo?.apkContentsSigners?.toSet() else info.signatures?.toSet()
        val trusted = signers(current)
        return candidate.packageName == packageName && candidate.versionName == tag.removePrefix("v") &&
            code(candidate) > code(current) && !trusted.isNullOrEmpty() && signers(candidate) == trusted
    }

    private fun install(file: File) {
        if (installerOpened || isFinishing) return
        try {
            if (Build.VERSION.SDK_INT >= 26 && !packageManager.canRequestPackageInstalls()) {
                if (permissionRequested) {
                    errorMessage("이 앱의 설치 권한이 허용되지 않아 업데이트를 중단했습니다.")
                    return
                }
                permissionRequested = true
                dialog.setMessage("Android에서 이 앱의 설치 권한을 확인한 뒤 돌아오세요.")
                startActivity(Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:$packageName")))
                return
            }
            val uri = FileProvider.getUriForFile(this, "$packageName.updates", file)
            installerOpened = true
            startActivity(Intent(Intent.ACTION_VIEW).setDataAndType(uri, "application/vnd.android.package-archive")
                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION))
            finish()
        } catch (_: Exception) { errorMessage("Android 설치 화면을 열 수 없습니다. 기기 설정을 확인해 주세요.") }
    }

    override fun onPause() {
        resumed = false
        super.onPause()
    }

    override fun onResume() {
        super.onResume()
        resumed = true
        saved?.let { install(it) }
    }

    private fun errorMessage(message: String) {
        if (isFinishing || isDestroyed) return
        saved = null
        dialog.dismiss()
        AlertDialog.Builder(this).setTitle("업데이트 안내").setMessage(message)
            .setPositiveButton("확인") { _, _ -> finish() }.setOnCancelListener { finish() }.show()
    }

    override fun onDestroy() {
        task?.interrupt()
        if (::dialog.isInitialized) dialog.dismiss()
        super.onDestroy()
    }
}
