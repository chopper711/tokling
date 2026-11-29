package com.tokenpet.data

import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/** 每台电脑的协商密钥由 Android 密钥库单独加密，备份里只有密文。 */
internal object ControlKeys {
    private fun alias(host: String) = "tokenpet.control.$host"
    private fun store() = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
    private fun wrappingKey(host: String): SecretKey? = store().getKey(alias(host), null) as? SecretKey

    fun save(host: String, key: ByteArray) {
        val name = alias(host)
        val wrapping = wrappingKey(host) ?: KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore").run {
            init(KeyGenParameterSpec.Builder(name, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build())
            generateKey()
        }
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, wrapping)
        TokenStore.set(ControlCrypto.encode(cipher.iv + cipher.doFinal(key)), name)
        check(load(host)?.contentEquals(key) == true)
    }

    fun load(host: String): ByteArray? = runCatching {
        val wrapped = ControlCrypto.decode(TokenStore.get(alias(host)) ?: return null)
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, wrappingKey(host) ?: return null, GCMParameterSpec(128, wrapped, 0, 12))
        cipher.doFinal(wrapped, 12, wrapped.size - 12).takeIf { it.size == 32 }
    }.getOrNull()

    fun delete(host: String) {
        TokenStore.delete(alias(host))
        runCatching { store().deleteEntry(alias(host)) }
    }
}
