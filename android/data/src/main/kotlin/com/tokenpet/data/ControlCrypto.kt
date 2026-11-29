package com.tokenpet.data

import com.google.crypto.tink.subtle.X25519
import kotlinx.serialization.Serializable
import java.nio.ByteBuffer
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.Base64
import java.util.Locale
import javax.crypto.Cipher
import javax.crypto.Mac
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

@Serializable
internal data class ControlEnvelope(val v: Int, val ts: Long, val n: String, val c: String)
internal data class ControlSecret(val key: ByteArray, val code: String)

internal object ControlCrypto {
    private val random = SecureRandom()
    fun encode(bytes: ByteArray): String = Base64.getUrlEncoder().withoutPadding().encodeToString(bytes)
    fun decode(value: String): ByteArray = Base64.getUrlDecoder().decode(value)
    fun privateKey(): ByteArray = X25519.generatePrivateKey()
    fun publicKey(privateKey: ByteArray): ByteArray = X25519.publicFromPrivate(privateKey)

    fun derive(privateKey: ByteArray, helperPublic: ByteArray): ControlSecret {
        require(privateKey.size == 32 && helperPublic.size == 32)
        val shared = X25519.computeSharedSecret(privateKey, helperPublic)
        require(shared.any { it != 0.toByte() })
        val salt = MessageDigest.getInstance("SHA-256").digest(publicKey(privateKey) + helperPublic)
        val prk = mac(salt, shared)
        // 两个输出都不超过一个 SHA-256 块，HKDF 的展开计数器从 1 开始。
        fun expand(label: String) = mac(prk, "tokenpet-control-v1 $label".toByteArray() + byteArrayOf(1))
        val number = ByteBuffer.wrap(expand("code")).int.toLong() and 0xffffffffL
        return ControlSecret(expand("key"), String.format(Locale.ROOT, "%04d", number % 10000))
    }

    private fun mac(key: ByteArray, data: ByteArray): ByteArray =
        Mac.getInstance("HmacSHA256").apply { init(SecretKeySpec(key, "HmacSHA256")) }.doFinal(data)

    private fun cipher(mode: Int, key: ByteArray, nonce: ByteArray, dir: String, method: String, path: String, ts: Long): Cipher {
        require(key.size == 32 && nonce.size == 12)
        return Cipher.getInstance("AES/GCM/NoPadding").apply {
            init(mode, SecretKeySpec(key, "AES"), GCMParameterSpec(128, nonce))
            updateAAD("$dir|${method.uppercase(Locale.ROOT)}|${path.substringBefore('?')}|$ts".toByteArray())
        }
    }

    fun seal(plain: ByteArray, key: ByteArray, dir: String, method: String, path: String, ts: Long,
             nonce: ByteArray = ByteArray(12).also(random::nextBytes)): ControlEnvelope {
        val encrypted = cipher(Cipher.ENCRYPT_MODE, key, nonce, dir, method, path, ts).doFinal(plain)
        return ControlEnvelope(1, ts, encode(nonce), encode(encrypted))
    }

    fun open(env: ControlEnvelope, key: ByteArray, dir: String, method: String, path: String): ByteArray {
        require(env.v == 1)
        return cipher(Cipher.DECRYPT_MODE, key, decode(env.n), dir, method, path, env.ts).doFinal(decode(env.c))
    }
}
