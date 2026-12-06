package com.tokenpet.app

import android.content.pm.ApplicationInfo
import android.os.Bundle
import android.view.WindowManager
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.lifecycle.lifecycleScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.core.view.WindowCompat
import com.tokenpet.core.PetStyle
import com.tokenpet.core.Prefs
import com.tokenpet.data.ControlClient
import com.tokenpet.data.ControlFeed
import com.tokenpet.data.HelperClient
import com.tokenpet.data.SessionFeed
import com.tokenpet.featuremain.RootScreen
import com.tokenpet.featuresettings.HomeApproval
import com.tokenpet.featuresettings.RemoteScreen
import com.tokenpet.featuresettings.MoodSheetScreen
import com.tokenpet.featuresettings.SessionsScreen
import com.tokenpet.featuresettings.SettingsScreen
import com.tokenpet.notify.SessionAlerts
import com.tokenpet.uikit.Store

/**
 * 唯一的页面：挂机屏占满窗口，设置页和会话列表整屏盖在上面。
 * 调试用的启动参数（只影响这一次启动后写进偏好的值）：
 *   adb shell am start -n com.tokenpet.app/.MainActivity --ez skins.override true
 *   --es theme holo --es petStyle cat --es open settings|sessions|chat|newchat|control|moods|share
 */
class MainActivity : ComponentActivity() {
    private lateinit var client: HelperClient
    private lateinit var feed: SessionFeed

    private lateinit var control: ControlClient
    private lateinit var remote: ControlFeed

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        // 应用开着时不锁屏，这就是“常亮”
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        WindowCompat.setDecorFitsSystemWindows(window, false)

        // 单眼核心下线：存的 core 改成面罩双眼，设置页的选中状态才对得上
        PetStyle.migrateRaw(Prefs.string("petStyle"))?.let { Prefs.set("petStyle", it) }
        val extras = intent?.extras?.takeIf { applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE != 0 }
        extras?.let { e ->
            if (e.containsKey("skins.override")) Prefs.set("skins.override", e.getBoolean("skins.override"))
            e.getString("theme")?.let { Prefs.set("theme", it) }
            e.getString("petStyle")?.let { Prefs.set("petStyle", it) }
        }
        Store.syncDebugOverrides()
        val open = extras?.getString("open")

        client = HelperClient(applicationContext)
        val forceDemo = extras?.getBoolean("demoSessions") == true
        feed = SessionFeed(client).apply { this.forceDemo = forceDemo }
        control = ControlClient(client, forceDemo)
        remote = ControlFeed(control).apply {
            onNewApproval = { a ->
                SessionAlerts.newApproval(applicationContext, a.sessionKey, a.id, a.tool.takeIf { it in setOf("claude", "codex", "antigravity") } ?: a.sessionKey.substringBefore(':'), a.project, !a.choices.isNullOrEmpty())
            }
        }

        setContent {
            var showSettings by rememberSaveable { mutableStateOf(open == "settings") } // 换语言重建页面后还停在设置页
            var showSessions by remember { mutableStateOf(open == "sessions") }
            var remotePage by rememberSaveable { mutableStateOf(open?.takeIf { it in setOf("chat", "newchat", "control") }) }
            var celebrate by remember { mutableIntStateOf(0) }
            Box(Modifier.fillMaxSize()) {
                if (open == "moods") {
                    MoodSheetScreen()
                } else {
                    RootScreen(client, feed, onOpenSettings = { showSettings = true }, onOpenSessions = { showSessions = true },
                        onOpenChat = if (control.isDemo || "control" in control.capabilities) ({ remotePage = "newchat" }) else null,
                        chatRunning = remote.chats.any { it.running }, pendingApprovals = remote.approvals.size, approvalCard = { HomeApproval(remote) },
                        celebrateToken = celebrate, openShare = open == "share",
                        covered = showSettings || showSessions || remotePage != null)
                    if (showSessions) SessionsScreen(client, feed, remote, onDone = { showSessions = false })
                    if (showSettings) SettingsScreen(client, feed, remote, onDone = { showSettings = false }, onPurchased = { celebrate += 1 })
                    remotePage?.let { RemoteScreen(remote, it) { remotePage = null } }
                }
            }
        }
    }

    override fun onStart() {
        super.onStart()
        client.start()
        feed.start()
        remote.start(lifecycleScope)
    }

    /** 退到后台就不再找电脑、不再拉数据，省电 */
    override fun onStop() {
        super.onStop()
        remote.stop()
        feed.stop()
        client.stop()
    }
}
