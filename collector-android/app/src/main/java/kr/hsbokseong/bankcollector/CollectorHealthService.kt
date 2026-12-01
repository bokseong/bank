package kr.hsbokseong.bankcollector

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.Service
import android.content.Intent
import android.os.IBinder

/**
 * 수집기 화면이 닫혀도 운영자가 알림 영역에서 수집기 실행 상태를 확인하도록 한다.
 * 실제 입금 감지는 시스템이 바인딩하는 BankNotificationListener가 담당하며, 실패한
 * 업로드는 WorkManager가 네트워크 복구 뒤 재시도한다.
 */
class CollectorHealthService : Service() {
  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    createChannel()
    startForeground(NOTIFICATION_ID, notification())
    return START_STICKY
  }

  override fun onBind(intent: Intent?): IBinder? = null

  private fun createChannel() {
    val channel = NotificationChannel(CHANNEL_ID, "입금 수집 상태", NotificationManager.IMPORTANCE_LOW)
    channel.description = "복성고 축제은행 입금 알림 수집기의 실행 상태를 표시합니다."
    getSystemService(NotificationManager::class.java).createNotificationChannel(channel)
  }

  private fun notification(): Notification = Notification.Builder(this, CHANNEL_ID)
    .setSmallIcon(android.R.drawable.stat_notify_sync)
    .setContentTitle("복성고 입금 수집기 실행 중")
    .setContentText("은행 입금 알림을 확인하고, 네트워크가 복구되면 보류된 전송을 재시도합니다.")
    .setOngoing(true)
    .build()

  companion object {
    private const val CHANNEL_ID = "collector_health"
    private const val NOTIFICATION_ID = 2101
  }
}
