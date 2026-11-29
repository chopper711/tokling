package com.tokenpet.featuresettings

import com.tokenpet.core.localized
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Laptop
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.tokenpet.data.DirectBalance
import com.tokenpet.data.HelperClient
import com.tokenpet.data.SessionFeed
import com.tokenpet.pet.Haptics
import com.tokenpet.uikit.Footnote
import com.tokenpet.uikit.RowDivider
import com.tokenpet.uikit.Sheet
import com.tokenpet.uikit.SheetPage
import com.tokenpet.uikit.SheetRow
import com.tokenpet.uikit.SheetSection
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch

/** 连接电脑：点一下找到的电脑、手动填地址，或者用配对码 */
@Composable
internal fun PairingScreen(client: HelperClient, feed: SessionFeed, onDone: () -> Unit) {
    val scope = rememberCoroutineScope()
    // 选中的电脑记服务名：刚发现时地址还没解析完，id 之后可能会变
    var selected by remember { mutableStateOf<String?>(null) }
    var waitingFor by remember { mutableStateOf<String?>(null) } // 正在等哪台电脑点“允许”
    var requestJob by remember { mutableStateOf<Job?>(null) }
    var code by remember { mutableStateOf("") }
    var manualAddress by remember { mutableStateOf("") }
    var showCode by remember { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }
    var message by remember { mutableStateOf<String?>(null) }

    LaunchedEffect(Unit) { client.startBrowsing() }

    fun connected() {
        Haptics.kaChing()
        feed.restart() // 换了数据来源，会话流从头来
        onDone()
    }

    fun cancelRequest() {
        requestJob?.cancel()
        requestJob = null
        waitingFor = null
    }

    // 发起“点一下确认”，等电脑上的结果
    fun ask(label: String, op: suspend () -> String?) {
        if (waitingFor != null) return
        Haptics.tick()
        message = null
        waitingFor = label
        requestJob = scope.launch {
            val err = op()
            waitingFor = null
            if (err != null) {
                message = err
                Haptics.angry()
            } else {
                connected()
            }
        }
    }

    fun doPair() {
        scope.launch {
            busy = true
            val host = client.found.firstOrNull { it.serviceName == selected }
            val err = try {
                if (manualAddress.isNotEmpty()) client.pair(manualAddress, code)
                else if (host != null) client.pair(host, code)
                else localized(R.string.pairing_screen_tap_a_computer_above_first)
            } finally {
                busy = false
            }
            if (err != null) {
                message = err
                Haptics.angry()
            } else {
                connected()
            }
        }
    }

    SheetPage(localized(R.string.pairing_screen_connect_to_computer), onDone, doneLabel = localized(R.string.growth_screen_back)) {
        SheetSection(header = localized(R.string.pairing_screen_computers_found), footer = localized(R.string.pairing_screen_open_tokenpet_helper_on_your_computer_tap)) {
            if (client.found.isEmpty()) {
                SheetRow {
                    CircularProgressIndicator(Modifier.size(18.dp), color = Sheet.dim, strokeWidth = 2.dp)
                    Spacer(Modifier.width(10.dp))
                    Text(localized(R.string.pairing_screen_looking_for_computers_on_the_same_wi), color = Sheet.dim, fontSize = 16.sp)
                }
            }
            client.found.forEachIndexed { i, h ->
                key(h.serviceName) {
                    if (i > 0) RowDivider()
                    SheetRow(
                        if (waitingFor == null) {
                            {
                                selected = h.serviceName
                                ask(h.serviceName) { client.requestPair(h) }
                            }
                        } else null,
                    ) {
                        Icon(Icons.Filled.Laptop, null, tint = Sheet.text, modifier = Modifier.size(20.dp))
                        Spacer(Modifier.width(10.dp))
                        Text(h.name, color = Sheet.text, fontSize = 16.sp, modifier = Modifier.weight(1f))
                        if (waitingFor == h.serviceName) {
                            CircularProgressIndicator(Modifier.size(18.dp), color = Sheet.dim, strokeWidth = 2.dp)
                        } else {
                            Text(localized(R.string.pairing_screen_connect), color = if (waitingFor == null) Sheet.accent else Sheet.dim, fontSize = 16.sp)
                        }
                    }
                }
            }
            if (waitingFor != null) {
                RowDivider()
                SheetRow {
                    Column {
                        Text(localized(R.string.pairing_screen_click_allow_on_your_computer), color = Sheet.text, fontSize = 17.sp, fontWeight = FontWeight.SemiBold)
                        Footnote(localized(R.string.pairing_screen_a_tokenpet_confirmation_dialog_popped_up_on))
                    }
                }
                RowDivider()
                SheetRow({ cancelRequest() }) { Text(localized(R.string.chat_screen_cancel), color = Sheet.accent, fontSize = 16.sp) }
            }
        }

        HelperDownloadButton()
        HelperBlockedTips()

        message?.let {
            SheetSection { SheetRow { Footnote(it, color = Sheet.red) } }
        }

        SheetSection(header = localized(R.string.pairing_screen_can_t_find_your_computer_enter_its), footer = localized(R.string.pairing_screen_some_routers_block_local_discovery_enter_your)) {
            SheetRow {
                SheetTextField(manualAddress, { manualAddress = it.trim() }, localized(R.string.pairing_screen_e_g_192_168_1_18), Modifier.weight(1f), keyboardType = KeyboardType.Uri)
                LinkText(localized(R.string.pairing_screen_connect), enabled = manualAddress.isNotEmpty() && waitingFor == null) {
                    val addr = manualAddress
                    ask("manual") { client.requestPair(addr) }
                }
            }
        }

        SheetSection {
            SheetRow({ showCode = !showCode }) {
                Text(localized(R.string.pairing_screen_connect_with_a_pairing_code), color = Sheet.text, fontSize = 16.sp, modifier = Modifier.weight(1f))
                Text(if (showCode) "⌄" else "›", color = Sheet.dim, fontSize = 18.sp)
            }
            if (showCode) {
                RowDivider()
                SheetRow { Footnote(localized(R.string.pairing_screen_run_tokenpet_pair_on_your_computer_to)) }
                RowDivider()
                SheetRow {
                    SheetTextField(
                        code, { v -> code = v.filter { it.isDigit() }.take(6) }, localized(R.string.pairing_screen_6_digits), Modifier.fillMaxWidth(),
                        keyboardType = KeyboardType.NumberPassword,
                        style = TextStyle(fontSize = 28.sp, fontWeight = FontWeight.Bold, fontFamily = FontFamily.Monospace),
                    )
                }
                RowDivider()
                val ready = code.length == 6 && !busy && (selected != null || manualAddress.isNotEmpty())
                SheetRow(if (ready) { { doPair() } } else null) {
                    Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.Center) {
                        if (busy) CircularProgressIndicator(Modifier.size(18.dp), color = Sheet.dim, strokeWidth = 2.dp)
                        else Text(localized(R.string.pairing_screen_pair), color = if (ready) Sheet.accent else Sheet.dim, fontSize = 16.sp, fontWeight = FontWeight.Bold)
                    }
                }
            }
        }
    }
}

/** 轻量模式：不装电脑端，在手机上填 DeepSeek、Kimi 的 API Key 直接看余额 */
@Composable
internal fun DirectKeysScreen(client: HelperClient, onDone: () -> Unit) {
    val scope = rememberCoroutineScope()
    val input = remember { mutableStateMapOf<String, String>() }
    val result = remember { mutableStateMapOf<String, String>() }
    var checking by remember { mutableStateOf<String?>(null) }
    // 存没存 Key 不是 Compose 状态，存了、删了以后拨一下这个数让页面重读
    var version by remember { mutableIntStateOf(0) }

    fun save(id: String) {
        val k = (input[id] ?: "").trim()
        if (k.isEmpty()) return
        scope.launch {
            checking = id
            try {
                DirectBalance.setKey(id, k)
                val p = DirectBalance.fetch(id)
                val b = p.balance
                if (b != null) {
                    result[id] = localized(R.string.pairing_screen_balance_found, com.tokenpet.core.Fmt.money(b.amount, b.currency))
                    input[id] = ""
                    Haptics.happy()
                } else {
                    DirectBalance.setKey(id, null) // Key 不对就不留着
                    result[id] = localized(R.string.pairing_screen_couldn_t_read_it, p.error ?: localized(R.string.pairing_screen_unknown_error))
                    Haptics.warning()
                }
            } finally {
                checking = null
                version += 1
            }
            client.loadUnpaired()
        }
    }

    SheetPage(localized(R.string.pairing_screen_enter_api_keys), onDone, doneLabel = localized(R.string.growth_screen_back)) {
        SheetSection {
            SheetRow { Footnote(localized(R.string.pairing_screen_your_key_stays_in_this_app_s)) }
        }
        for (svc in DirectBalance.services) {
            SheetSection(header = svc.name, footer = localized(R.string.pairing_screen_where_to_get_it, svc.hint)) {
                val saved = remember(version) { DirectBalance.key(svc.id) != null }
                val text = input[svc.id] ?: ""
                SheetRow {
                    SheetTextField(text, { input[svc.id] = it }, if (saved) localized(R.string.pairing_screen_already_saved_entering_a_new_one_replaces) else localized(R.string.pairing_screen_paste_api_key), Modifier.fillMaxWidth(),
                        keyboardType = KeyboardType.Password, secret = true)
                }
                RowDivider()
                SheetRow {
                    LinkText(if (checking == svc.id) localized(R.string.pairing_screen_checking) else localized(R.string.pairing_screen_save_check), enabled = checking == null && text.isNotBlank()) { save(svc.id) }
                    Spacer(Modifier.weight(1f))
                    if (saved) {
                        LinkText(localized(R.string.pairing_screen_delete), color = Sheet.red) {
                            DirectBalance.setKey(svc.id, null)
                            result.remove(svc.id)
                            version += 1
                            scope.launch { client.loadUnpaired() }
                        }
                    }
                }
                result[svc.id]?.let {
                    RowDivider()
                    SheetRow { Footnote(it) }
                }
            }
        }
        SheetSection {
            SheetRow { Footnote(localized(R.string.pairing_screen_to_see_claude_code_codex_and_antigravity)) }
            HelperDownloadButton()
            HelperBlockedTips()
        }
    }
}
