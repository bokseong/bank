package kr.hsbokseong.bank_collector

import android.util.Base64
import com.google.android.gms.tasks.Tasks
import com.google.cloud.recaptcha.passwordcheck.PasswordCheckVerifier
import com.google.firebase.functions.FirebaseFunctions
import com.google.firebase.functions.HttpsCallableOptions
import java.util.concurrent.CompletableFuture
import java.util.concurrent.ExecutorService
import java.util.concurrent.TimeUnit

// The verifier and its one-use private key stay on this device.
internal fun checkPassword(email: String, password: String, executor: ExecutorService): CompletableFuture<Boolean> {
    val verifier = PasswordCheckVerifier(executor)
    fun encode(bytes: ByteArray) = Base64.encodeToString(bytes, Base64.NO_WRAP)
    fun decode(value: Any?) = Base64.decode(value as String, Base64.NO_WRAP)
    return verifier.createVerification(email, password).thenComposeAsync({ verification ->
        val request = mapOf(
            "lookupHashPrefix" to encode(verification.lookupHashPrefix),
            "encryptedUserCredentialsHash" to encode(verification.encryptedUserCredentialsHash)
        )
        val options = HttpsCallableOptions.Builder().setLimitedUseAppCheckTokens(true).build()
        val call = FirebaseFunctions.getInstance("asia-northeast3")
            .getHttpsCallable("checkPasswordExposure", options)
        val reply = Tasks.await(call.call(request), 12, TimeUnit.SECONDS).data as Map<*, *>
        val encrypted = decode(reply["reencryptedUserCredentialsHash"])
        val prefixes = (reply["encryptedLeakMatchPrefixes"] as List<*>).map { decode(it) }
        require(encrypted.size == 33 && prefixes.all { it.size in 1..32 })
        verifier.verify(verification, encrypted, prefixes)
    }, executor).thenApply { it.areCredentialsLeaked() }
}
