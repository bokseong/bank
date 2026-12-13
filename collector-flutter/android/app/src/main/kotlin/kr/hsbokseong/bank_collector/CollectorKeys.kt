package kr.hsbokseong.bank_collector

import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import java.nio.charset.StandardCharsets
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.Signature

/** Device-bound RSA key. The private key never leaves Android Keystore. */
object CollectorKeys {
    private const val alias = "bokseong_collector_signing_v1"

    private fun keyStore(): KeyStore = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }

    @Synchronized private fun ensureKey() {
        if (keyStore().containsAlias(alias)) return
        KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_RSA, "AndroidKeyStore").apply {
            initialize(
                KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_SIGN or KeyProperties.PURPOSE_VERIFY)
                    .setDigests(KeyProperties.DIGEST_SHA256)
                    .setSignaturePaddings(KeyProperties.SIGNATURE_PADDING_RSA_PKCS1)
                    .setKeySize(2048)
                    .build(),
            )
            generateKeyPair()
        }
    }

    fun publicKeySpki(): String {
        ensureKey()
        return Base64.encodeToString(keyStore().getCertificate(alias).publicKey.encoded, Base64.NO_WRAP)
    }

    fun sign(canonicalEvent: String): String {
        ensureKey()
        val entry = keyStore().getEntry(alias, null) as KeyStore.PrivateKeyEntry
        val signer = Signature.getInstance("SHA256withRSA")
        signer.initSign(entry.privateKey)
        signer.update(canonicalEvent.toByteArray(StandardCharsets.UTF_8))
        return Base64.encodeToString(signer.sign(), Base64.NO_WRAP)
    }
}
