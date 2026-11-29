package com.tokenpet.data

import com.tokenpet.data.ControlEnrollment.Result
import org.junit.Assert.*
import org.junit.Test

class ControlEnrollmentTest {
    @Test fun onlyExplicitAllowFromSuccessfulPollGrantsPermission() {
        assertEquals(Result.Allowed, ControlEnrollment.poll(200, jsonObject("""{"status":"allow"}""")))
        for (reply in listOf("{}", """{"status":true}""", """{"status":"granted"}""", "无效回复")) {
            assertEquals(Result.TimedOut, ControlEnrollment.poll(200, jsonObject(reply)))
        }
        assertEquals(Result.TimedOut, ControlEnrollment.poll(403, jsonObject("""{"status":"allow"}""")))
        assertEquals(Result.Pending, ControlEnrollment.poll(200, jsonObject("""{"status":"pending"}""")))
        assertEquals(Result.Denied, ControlEnrollment.poll(200, jsonObject("""{"status":"deny"}""")))
    }

    @Test fun capabilitiesBelongToThisComputerAndNeedASuccessfulHello() {
        val hello = jsonObject("""{"id":"a","caps":["control","chatAdopt",true]}""")
        assertEquals(setOf("control", "chatAdopt"), ControlEnrollment.capabilities(200, hello, "a"))
        assertNull(ControlEnrollment.capabilities(200, hello, "b"))
        assertEquals(emptySet<String>(), ControlEnrollment.capabilities(404, hello, "a"))
        assertEquals(emptySet<String>(), ControlEnrollment.capabilities(200, jsonObject("{}"), "a"))
    }
}
