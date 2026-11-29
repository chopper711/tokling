package com.tokenpet.data

import com.tokenpet.core.localized
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/** 未知字段、旧版小助手和错误回复都不能产生新的授权。 */
internal object ControlEnrollment {
    fun capabilities(status: Int, hello: JsonObject, hostId: String): Set<String>? {
        if (hello.str("id")?.let { it != hostId } == true) return null
        if (status != 200) return emptySet()
        return (hello["caps"] as? JsonArray).orEmpty()
            .mapNotNull { (it as? JsonPrimitive)?.takeIf { value -> value.isString }?.content }.toSet()
    }

    enum class Result { Pending, Allowed, Denied, TimedOut, Disconnected }

    fun poll(status: Int, response: JsonObject): Result {
        if (status != 200) return Result.TimedOut
        return when (response.str("status")) {
            "allow" -> Result.Allowed
            "deny" -> Result.Denied
            "pending" -> Result.Pending
            else -> Result.TimedOut
        }
    }

    fun failure(result: Result, button: String): String = when (result) {
        Result.Denied -> localized(R.string.control_enrollment_you_clicked_deny_on_your_computer_so, button)
        Result.Disconnected -> localized(R.string.control_enrollment_lost_connection_to_the_computer_while_confirming, button)
        else -> localized(R.string.control_enrollment_nobody_clicked_the_dialog_on_your_computer, button)
    }

    fun rejected(error: Exception, button: String): String = when ((error as? ControlException)?.code) {
        "busy" -> localized(R.string.control_enrollment_a_confirmation_dialog_is_already_waiting_on, button)
        "cooldown" -> localized(R.string.control_enrollment_the_last_request_didn_t_go_through, button)
        "badRequest" -> localized(R.string.control_enrollment_your_computer_didn_t_understand_the_request)
        "unpaired" -> localized(R.string.control_enrollment_your_computer_no_longer_recognizes_this_phone)
        null -> localized(R.string.control_enrollment_can_t_reach_your_computer_make_sure, button)
        else -> error.message.orEmpty()
    }
}
