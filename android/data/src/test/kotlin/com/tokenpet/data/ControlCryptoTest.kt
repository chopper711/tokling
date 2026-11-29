package com.tokenpet.data

import com.tokenpet.core.TokenPetJson
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

class ControlCryptoTest {
    private val vectors = TokenPetJson.parseToJsonElement(
        requireNotNull(javaClass.getResource("/control-vectors.json")).readText()
    ).jsonArray.map { it.jsonObject }
    private fun JsonObject.field(name: String) = getValue(name).jsonPrimitive.content

    @Test fun sharedKeysAndConfirmationCodesMatchHelper() {
        for (v in vectors) {
            val secret = ControlCrypto.derive(ControlCrypto.decode(v.field("phonePriv")), ControlCrypto.decode(v.field("helperPub")))
            assertEquals(v.field("key"), ControlCrypto.encode(secret.key))
            assertEquals(v.field("code"), secret.code)
        }
    }

    @Test fun envelopesMatchInBothDirectionsAndEvents() {
        for (v in vectors) {
            val key = ControlCrypto.decode(v.field("key"))
            val env = TokenPetJson.decodeFromJsonElement(ControlEnvelope.serializer(), v.getValue("envelope"))
            val dir = v.field("dir")
            val method = v.field("method")
            val path = v.field("path")
            val plain = v.getValue("plain").toString().toByteArray()
            assertEquals(env, ControlCrypto.seal(plain, key, dir, method, path, env.ts, ControlCrypto.decode(env.n)))
            assertArrayEquals(plain, ControlCrypto.open(env, key, dir, method, "$path?since=7"))
        }
    }

    @Test fun alteredOrReflectedEnvelopeFailsAuthentication() {
        val v = vectors.first()
        val key = ControlCrypto.decode(v.field("key"))
        val env = TokenPetJson.decodeFromJsonElement(ControlEnvelope.serializer(), v.getValue("envelope"))
        for ((dir, method, path) in listOf(Triple("evt", "POST", v.field("path")), Triple("req", "GET", v.field("path")),
            Triple("req", "POST", "/v1/control/events"))) {
            assertTrue(runCatching { ControlCrypto.open(env, key, dir, method, path) }.isFailure)
        }
        for (invalid in listOf(env.copy(v = 2), env.copy(ts = env.ts + 1), env.copy(n = ""), env.copy(c = env.c.dropLast(4)))) {
            assertTrue(runCatching { ControlCrypto.open(invalid, key, "req", "POST", v.field("path")) }.isFailure)
        }
    }

    @Test fun invalidPeerCannotNegotiateAKey() {
        for (bad in listOf(ByteArray(32), ByteArray(31))) {
            assertTrue(runCatching { ControlCrypto.derive(ControlCrypto.privateKey(), bad) }.isFailure)
        }
    }
}
