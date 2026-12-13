package kr.hsbokseong.bank_collector

import android.content.Context
import android.provider.Settings
import androidx.work.*
import com.google.android.gms.tasks.Tasks
import com.google.firebase.functions.FirebaseFunctions
import com.google.firebase.functions.FirebaseFunctionsException
import java.security.MessageDigest
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.ExecutionException
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

class DepositUploadWorker(context: Context, params: WorkerParameters) : Worker(context, params) {
    override fun doWork(): Result {
        // Retain the input format of queued jobs from 1.3.1.
        val uid = inputData.getString("collectorUid") ?: return Result.failure()
        val event = DepositEvent(
            inputData.getString("notificationKey") ?: return Result.failure(),
            inputData.getString("sourcePackage") ?: return Result.failure(),
            inputData.getLong("receivedAt", 0), inputData.getLong("amount", 0),
            inputData.getString("senderName").orEmpty()
        )
        return when (send(applicationContext, uid, event)) {
            Outcome.DONE -> Result.success()
            Outcome.STOP -> Result.failure()
            Outcome.RETRY -> Result.retry()
        }
    }

    private enum class Outcome { DONE, STOP, RETRY }

    companion object {
        private val executor = Executors.newFixedThreadPool(2)
        private val sending = ConcurrentHashMap.newKeySet<String>()

        private fun identity(uid: String, event: DepositEvent): String {
            val raw = "$uid|${event.sourcePackage}|${event.notificationKey}|${event.receivedAt}|${event.amount}"
            return "deposit-" + MessageDigest.getInstance("SHA-256").digest(raw.toByteArray())
                .joinToString("") { "%02x".format(it) }
        }

        private fun send(context: Context, uid: String, event: DepositEvent): Outcome {
            if (event.amount !in 1L..20_000L || event.receivedAt <= 0 ||
                System.currentTimeMillis() - event.receivedAt > TimeUnit.HOURS.toMillis(4)) return Outcome.STOP
            if (CollectorStore.owner(context, event.receivedAt) != uid) return Outcome.STOP
            val name = identity(uid, event)
            if (!sending.add(name)) return Outcome.RETRY
            return try {
                val device = Settings.Secure.getString(context.contentResolver, Settings.Secure.ANDROID_ID)
                val nonce = UUID.randomUUID().toString().replace("-", "")
                val key = event.notificationKey.trim().take(200)
                val source = event.sourcePackage.trim().take(160)
                val sender = event.senderName.trim().take(40)
                val signed = CollectorKeys.sign(listOf(device, key, source, event.receivedAt,
                    event.amount, sender, nonce).joinToString("|"))
                val body = mapOf("deviceId" to device, "notificationKey" to key, "receivedAt" to event.receivedAt,
                    "sourcePackage" to source, "amount" to event.amount, "senderName" to sender,
                    "nonce" to nonce, "signature" to signed)
                val call = FirebaseFunctions.getInstance("asia-northeast3").getHttpsCallable("ingestDepositNotificationV2")
                if (CollectorStore.owner(context, event.receivedAt) != uid) return Outcome.STOP
                val response = Tasks.await(call.call(mapOf("event" to body, "collectorUid" to uid)), 35, TimeUnit.SECONDS)
                val state = (response.data as? Map<*, *>)?.get("state")
                if (state in setOf("paid","duplicate","review_required")) {
                    CollectorStore.removeEvent(context, uid, event.notificationKey, event.receivedAt, event.amount)
                    Outcome.DONE
                } else Outcome.RETRY
            } catch (e: ExecutionException) {
                when ((e.cause as? FirebaseFunctionsException)?.code) {
                    FirebaseFunctionsException.Code.PERMISSION_DENIED, FirebaseFunctionsException.Code.UNAUTHENTICATED,
                    FirebaseFunctionsException.Code.INVALID_ARGUMENT, FirebaseFunctionsException.Code.FAILED_PRECONDITION,
                    FirebaseFunctionsException.Code.NOT_FOUND -> Outcome.STOP
                    else -> Outcome.RETRY
                }
            } catch (_: Exception) {
                Outcome.RETRY
            } finally {
                sending.remove(name)
            }
        }

        fun sendNow(context: Context, uid: String, event: DepositEvent) {
            val name = identity(uid, event)
            val manager = WorkManager.getInstance(context)
            // Persist a rescue job before the immediate attempt. It survives process
            // death. On a transient error replace only our own delayed job.
            fun job(delay: Long) = OneTimeWorkRequestBuilder<DepositUploadWorker>()
                .setInputData(workDataOf("collectorUid" to uid, "notificationKey" to event.notificationKey,
                    "sourcePackage" to event.sourcePackage, "receivedAt" to event.receivedAt,
                    "amount" to event.amount, "senderName" to event.senderName))
                .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
                .setInitialDelay(delay, TimeUnit.SECONDS)
                .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 10, TimeUnit.SECONDS)
                .build()
            val rescue = job(45)
            manager.enqueueUniqueWork(name, ExistingWorkPolicy.KEEP, rescue)
            executor.execute {
                when (send(context, uid, event)) {
                    Outcome.DONE, Outcome.STOP -> manager.cancelUniqueWork(name)
                    Outcome.RETRY -> {
                        manager.cancelWorkById(rescue.id)
                        manager.enqueueUniqueWork(name, ExistingWorkPolicy.KEEP, job(0))
                    }
                }
            }
        }
    }
}
