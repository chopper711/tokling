package com.tokenpet.notify

import com.tokenpet.core.localized
import android.Manifest
import android.app.AlarmManager
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import com.tokenpet.core.Prefs
import com.tokenpet.core.Snapshot
import com.tokenpet.core.TokenPetJson
import kotlinx.serialization.Serializable
import kotlinx.serialization.builtins.ListSerializer
import java.time.Instant

/**
 * 额度提醒：全部是手机本地定时通知，不需要服务器。
 * 每次拿到新数据都把待发的提醒整个重排一遍，时间以最新的重置时间为准。
 */
object Reminders {
    // 设置项（默认都开）
    const val resetKey = "remindReset"
    const val leftoverKey = "remindLeftover"
    const val runOutKey = "remindRunOut"
    const val authKey = "remindAuth"

    /** 用到多少时提醒，逗号分隔；空字符串表示关掉 */
    const val thresholdsKey = "remindThresholds"
    val thresholdChoices: List<Int> get() = ReminderRules.thresholdChoices
    val defaultThresholds: List<Int> get() = ReminderRules.defaultThresholds

    val thresholds: List<Int> get() = ReminderRules.thresholds(Prefs.string(thresholdsKey))

    /** 安卓 13 起发通知要用户点头；界面层用这个权限名去申请 */
    const val PERMISSION = Manifest.permission.POST_NOTIFICATIONS

    private const val PENDING_KEY = "tp.pending"
    private const val PREFIX = "tp."

    private fun on(key: String): Boolean = Prefs.bool(key, true)

    val settings: ReminderSettings
        get() = ReminderSettings(on(resetKey), on(leftoverKey), on(runOutKey), on(authKey), thresholds)

    /** 现在能不能发通知（权限给了、用户也没在系统设置里关掉） */
    fun canNotify(context: Context): Boolean = NotificationManagerCompat.from(context).areNotificationsEnabled()

    /**
     * 要不要弹系统的权限框：安卓 13 以上且还没给权限。
     * 和 iOS 一样，第一次连上电脑、有了真数据时再问，用户知道为什么要提醒。
     */
    fun needsPermissionRequest(context: Context): Boolean =
        Build.VERSION.SDK_INT >= 33 &&
            ContextCompat.checkSelfPermission(context, PERMISSION) != PackageManager.PERMISSION_GRANTED

    fun roundId(w: com.tokenpet.core.QuotaWindow): String = ReminderRules.roundId(w)
    fun isAuthProblem(text: String): Boolean = ReminderRules.isAuthProblem(text)

    /** 每次拿到新数据调一次：该马上说的马上发，定时的重新排 */
    fun reschedule(context: Context, s: Snapshot, now: Instant = Instant.now()) {
        val app = context.applicationContext
        Prefs.init(app)
        if (!canNotify(app)) return
        cancelPending(app)

        val plan = ReminderRules.plan(s, now, settings, { Prefs.int(it) }, { Prefs.bool(it) })
        for ((k, v) in plan.setInts) Prefs.set(k, v)
        for (k in plan.setFlags) Prefs.set(k, true)
        for (k in plan.clearFlags) Prefs.remove(k)

        val pending = mutableListOf<PendingNotice>()
        for (n in plan.notices) {
            val at = n.at
            // 十秒之内的直接发，不走闹钟（非精确闹钟会拖）
            if (at == null || at.toEpochMilli() - now.toEpochMilli() < 10_000) {
                Notices.post(app, Notices.QUOTA, PREFIX + n.id, n.title, n.body)
            } else {
                val p = PendingNotice(n.id, at.toEpochMilli(), n.title, n.body, n.onceKey)
                setAlarm(app, p)
                pending += p
            }
        }
        savePending(pending)
    }

    /** 把排着的定时提醒全部撤掉（已经发出去的通知不动） */
    fun cancelPending(context: Context) {
        val am = context.getSystemService(Context.ALARM_SERVICE) as AlarmManager
        for (p in loadPending()) am.cancel(alarmIntent(context, p.id, null))
        savePending(emptyList())
    }

    // ---- 以下是内部实现

    @Serializable
    internal data class PendingNotice(val id: String, val atMs: Long, val title: String, val body: String, val onceKey: String? = null)

    internal fun loadPending(): List<PendingNotice> =
        Prefs.string(PENDING_KEY)?.let {
            runCatching { TokenPetJson.decodeFromString(ListSerializer(PendingNotice.serializer()), it) }.getOrNull()
        } ?: emptyList()

    private fun savePending(list: List<PendingNotice>) {
        if (list.isEmpty()) Prefs.remove(PENDING_KEY)
        else Prefs.set(PENDING_KEY, TokenPetJson.encodeToString(ListSerializer(PendingNotice.serializer()), list))
    }

    private fun alarmIntent(context: Context, id: String, p: PendingNotice?): PendingIntent {
        // 用 data 区分每一条，撤销时凭同样的 Intent 找回来
        val i = Intent(context, ReminderReceiver::class.java)
            .setAction(ReminderReceiver.ACTION)
            .setData(Uri.parse("tokenpet://remind/" + Uri.encode(id)))
        if (p != null) {
            i.putExtra("id", p.id).putExtra("title", p.title).putExtra("body", p.body).putExtra("onceKey", p.onceKey)
        }
        return PendingIntent.getBroadcast(context, 0, i, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
    }

    /** 非精确闹钟：不用申请精确闹钟权限，系统可能晚几分钟才叫 */
    private fun setAlarm(context: Context, p: PendingNotice) {
        val am = context.getSystemService(Context.ALARM_SERVICE) as AlarmManager
        am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, p.atMs, alarmIntent(context, p.id, p))
    }

    /** 定时的那条到点了 */
    internal fun fired(context: Context, id: String, title: String, body: String, onceKey: String?) {
        Prefs.init(context)
        savePending(loadPending().filter { it.id != id })
        if (onceKey != null) Prefs.set(onceKey, true)
        Notices.post(context, Notices.QUOTA, PREFIX + id, title, body)
    }

    /** 手机重启后闹钟会丢，把还没到点的重新排上；已经过点的不补 */
    internal fun restoreAfterBoot(context: Context) {
        Prefs.init(context)
        val now = System.currentTimeMillis()
        val keep = loadPending().filter { it.atMs > now }
        for (p in keep) setAlarm(context, p)
        savePending(keep)
    }
}

class ReminderReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != ACTION) return
        val id = intent.getStringExtra("id") ?: return
        Reminders.fired(
            context.applicationContext, id,
            intent.getStringExtra("title") ?: "", intent.getStringExtra("body") ?: "",
            intent.getStringExtra("onceKey"),
        )
    }

    companion object {
        const val ACTION = "com.tokenpet.notify.REMIND"
    }
}

class BootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action == Intent.ACTION_BOOT_COMPLETED) Reminders.restoreAfterBoot(context.applicationContext)
    }
}

/** 通知渠道和发通知。额度提醒、任务提醒共用 */
internal object Notices {
    const val QUOTA = "quota"
    const val SESSION = "session"
    const val SESSION_URGENT = "session.urgent"

    private fun ensureChannels(context: Context) {
        val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        nm.createNotificationChannels(
            listOf(
                NotificationChannel(QUOTA, localized(R.string.reminders_quota_alerts), NotificationManager.IMPORTANCE_DEFAULT).apply {
                    description = localized(R.string.reminders_quota_resets_low_quota_and_expired_sign)
                },
                NotificationChannel(SESSION, localized(R.string.reminders_task_complete), NotificationManager.IMPORTANCE_DEFAULT).apply {
                    description = localized(R.string.reminders_ai_on_your_computer_finished_a_run)
                },
                NotificationChannel(SESSION_URGENT, localized(R.string.reminders_task_needs_you), NotificationManager.IMPORTANCE_HIGH).apply {
                    description = localized(R.string.reminders_ai_on_your_computer_needs_approval_has)
                },
            ),
        )
    }

    /** tag 相同的后一条顶掉前一条 */
    fun post(context: Context, channel: String, tag: String, title: String, body: String) {
        ensureChannels(context)
        val b = NotificationCompat.Builder(context, channel)
            .setSmallIcon(R.drawable.ic_tp_notify)
            .setContentTitle(title)
            .setContentText(body)
            .setStyle(NotificationCompat.BigTextStyle().bigText(body))
            .setAutoCancel(true)
            .setGroup(if (channel == QUOTA) "quota" else "session")
            .setPriority(if (channel == SESSION_URGENT) NotificationCompat.PRIORITY_HIGH else NotificationCompat.PRIORITY_DEFAULT)
        // 点通知回到应用
        context.packageManager.getLaunchIntentForPackage(context.packageName)?.let {
            b.setContentIntent(PendingIntent.getActivity(context, 0, it, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE))
        }
        try {
            NotificationManagerCompat.from(context).notify(tag, 0, b.build())
        } catch (_: SecurityException) {
            // 没给通知权限：不发
        }
    }

    fun cancel(context: Context, tag: String) {
        NotificationManagerCompat.from(context).cancel(tag, 0)
    }
}
