package com.tokenpet.pet

import com.tokenpet.core.localized
import com.tokenpet.core.Prefs

/**
 * 宠物的表情。raw 和 iOS 端的 rawValue 一致（表情图鉴按它存）。
 * title 是名字，hint 是没见过时显示的“怎么逗出来”。
 */
enum class Mood(val raw: String, private val titleRes: Int, private val hintRes: Int) {
    Idle("idle", R.string.mood_normal, R.string.mood_just_how_it_usually_is),
    Happy("happy", R.string.mood_happy, R.string.mood_double_tap_it),
    Smug("smug", R.string.mood_smug, R.string.mood_when_your_savings_go_up),
    Worried("worried", R.string.mood_worried, R.string.mood_quota_over_85_used),
    Sleepy("sleepy", R.string.mood_sleepy, R.string.mood_at_night_or_keep_pressing_it),
    Asleep("asleep", R.string.mood_asleep, R.string.mood_ignore_it_for_a_long_time),
    Dizzy("dizzy", R.string.mood_dizzy, R.string.mood_shake_the_phone_or_let_ai_work),
    Angry("angry", R.string.mood_angry, R.string.mood_tap_five_times_in_a_row),
    Love("love", R.string.mood_love_you, R.string.mood_pet_it_back_and_forth),
    Thinking("thinking", R.string.mood_thinking, R.string.mood_ai_on_your_computer_is_thinking),
    Surprised("surprised", R.string.mood_surprised, R.string.mood_tap_once),

    // 点击节奏、位置、拖动方式、摇晃、闲置都会触发不同表情
    Shy("shy", R.string.mood_shy, R.string.mood_pat_its_head_a_few_times),
    Starry("starry", R.string.mood_starry_eyes, R.string.mood_tap_three_times_quickly),
    Cry("cry", R.string.mood_crying, R.string.mood_keep_poking_it),
    Annoyed("annoyed", R.string.mood_annoyed, R.string.mood_poke_its_eye),
    Squint("squint", R.string.mood_squinting, R.string.mood_bring_your_finger_close_to_its_eyes),
    Dead("dead", R.string.mood_knocked_out, R.string.mood_shake_twice_in_a_row),
    Suspicious("suspicious", R.string.mood_suspicious, R.string.mood_stares_at_you_now_and_then),
    Excited("excited", R.string.mood_excited, R.string.mood_tap_along_to_a_beat),
    Bored("bored", R.string.mood_bored, R.string.mood_left_alone_for_a_long_time),
    Focused("focused", R.string.mood_focused, R.string.mood_ai_is_writing_code),
    Scared("scared", R.string.mood_scared, R.string.mood_swipe_your_finger_past_quickly),
    Confused("confused", R.string.mood_confused, R.string.mood_ai_gets_stuck),
    Sad("sad", R.string.mood_sad, R.string.mood_quota_used_up_sad_now_and_then),
    Giggle("giggle", R.string.mood_giggling, R.string.mood_tickle_its_chin_or_rub_back_and),
    Pout("pout", R.string.mood_sulking, R.string.mood_tap_it_again_after_making_it_cry),
    Blank("blank", R.string.mood_blank, R.string.mood_zones_out_now_and_then),

    // 电脑上干活久了吃力出汗；干完活吹口哨磨洋工
    Strain("strain", R.string.mood_straining, R.string.mood_ai_on_your_computer_works_15_minutes),
    Whistle("whistle", R.string.mood_whistling, R.string.mood_work_on_your_computer_is_done);

    val hint: String get() = localized(hintRes)

    val title: String get() = localized(titleRes)

    companion object {
        /** 表情图鉴的排列顺序 */
        val catalog: List<Mood> = listOf(
            Idle, Happy, Smug, Love, Shy, Giggle, Excited, Starry,
            Surprised, Thinking, Focused, Suspicious, Confused, Blank, Bored, Sleepy,
            Asleep, Worried, Sad, Cry, Annoyed, Pout, Angry, Squint,
            Scared, Dizzy, Dead, Strain, Whistle,
        )

        fun byRaw(raw: String?): Mood? = entries.firstOrNull { it.raw == raw }
    }
}

/** 见过哪些表情：存在本机，成长页的“表情图鉴”读它 */
object MoodDex {
    private const val KEY = "seenMoods"
    private var cache: MutableSet<String>? = null

    val seen: Set<String>
        get() = cache ?: load().also { cache = it }

    private fun load(): MutableSet<String> =
        runCatching { Prefs.raw.getStringSet(KEY, emptySet())?.toMutableSet() }.getOrNull() ?: mutableSetOf()

    fun saw(m: Mood) {
        val s = cache ?: load().also { cache = it }
        if (!s.add(m.raw)) return
        runCatching { Prefs.raw.edit().putStringSet(KEY, HashSet(s)).apply() }
    }
}
