package kr.hsbokseong.bankcollector

import android.content.Context
import androidx.work.Constraints
import androidx.work.Data
import androidx.work.NetworkType
import androidx.work.Worker
import androidx.work.WorkerParameters
import com.google.firebase.functions.FirebaseFunctions
import com.google.firebase.functions.FirebaseFunctionsException

class DepositUploadWorker(context: Context, params: WorkerParameters) : Worker(context, params) {
  override fun doWork(): Result {
    val event = hashMapOf<String, Any>("deviceId" to inputData.getString("deviceId")!!, "notificationKey" to inputData.getString("notificationKey")!!, "sourcePackage" to inputData.getString("sourcePackage")!!, "receivedAt" to inputData.getLong("receivedAt", 0), "amount" to inputData.getLong("amount", 0), "senderName" to inputData.getString("senderName")!!, "nonce" to inputData.getString("nonce")!!, "signature" to inputData.getString("signature")!!)
    return try {
      com.google.android.gms.tasks.Tasks.await(FirebaseFunctions.getInstance("asia-northeast3").getHttpsCallable("ingestDepositNotificationV2").call(hashMapOf("event" to event)))
      Result.success()
    } catch (error: FirebaseFunctionsException) {
      when (error.code) {
        FirebaseFunctionsException.Code.INVALID_ARGUMENT,
        FirebaseFunctionsException.Code.PERMISSION_DENIED,
        FirebaseFunctionsException.Code.UNAUTHENTICATED,
        FirebaseFunctionsException.Code.FAILED_PRECONDITION,
        FirebaseFunctionsException.Code.NOT_FOUND -> Result.failure()
        else -> Result.retry()
      }
    } catch (_: Exception) { Result.retry() }
  }
  companion object {
    fun data(event: DepositEvent) = Data.Builder().putString("deviceId", event.deviceId).putString("notificationKey", event.notificationKey).putString("sourcePackage", event.sourcePackage).putLong("receivedAt", event.receivedAt).putLong("amount", event.amount).putString("senderName", event.senderName).putString("nonce", event.nonce).putString("signature", event.signature).build()
    fun networkConstraints() = Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build()
  }
}
