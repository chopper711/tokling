package com.tokenpet.featuremain

import com.tokenpet.core.localized
import com.tokenpet.core.localizedQuantity
import android.content.Intent
import android.net.Uri
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.HelpOutline
import androidx.compose.material.icons.filled.Build
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material.icons.filled.Dangerous
import androidx.compose.material.icons.filled.Error
import androidx.compose.material.icons.outlined.OfflineBolt
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.tokenpet.core.Fmt
import com.tokenpet.core.ServiceStatus
import com.tokenpet.core.ServiceStatusReport
import com.tokenpet.core.Theme
import com.tokenpet.core.hex
import com.tokenpet.core.parseIsoDate
import com.tokenpet.data.HelperClient
import com.tokenpet.pet.Haptics
import com.tokenpet.uikit.Footnote
import com.tokenpet.uikit.LabeledRow
import com.tokenpet.uikit.RowDivider
import com.tokenpet.uikit.Sheet
import com.tokenpet.uikit.SheetPage
import com.tokenpet.uikit.SheetRow
import com.tokenpet.uikit.SheetSection
import kotlinx.coroutines.launch

internal fun statusColor(level: String, theme: Theme): Color = when (level) {
    "ok" -> hex(0x3DFF8A)
    "minor", "maintenance" -> theme.gold
    "major", "critical" -> theme.warn
    else -> theme.dim
}

private fun statusIcon(level: String): ImageVector = when (level) {
    "ok" -> Icons.Filled.CheckCircle
    "minor" -> Icons.Filled.Error
    "maintenance" -> Icons.Filled.Build
    "major", "critical" -> Icons.Filled.Dangerous
    else -> Icons.AutoMirrored.Outlined.HelpOutline
}

private fun componentText(s: String): String = when (s) {
    "operational" -> localized(R.string.service_status_sheet_normal)
    "degraded_performance" -> localized(R.string.service_status_sheet_slow)
    "partial_outage" -> localized(R.string.service_status_sheet_partial_outage)
    "major_outage" -> localized(R.string.service_status_sheet_outage)
    "under_maintenance" -> localized(R.string.service_status_sheet_maintenance)
    else -> s
}

private fun incidentStatusText(s: String): String = when (s) {
    "investigating" -> localized(R.string.service_status_sheet_investigating)
    "identified" -> localized(R.string.service_status_sheet_cause_identified)
    "monitoring" -> localized(R.string.service_status_sheet_fixed_monitoring)
    "update" -> localized(R.string.service_status_sheet_update)
    "scheduled" -> localized(R.string.service_status_sheet_scheduled_maintenance)
    "in_progress" -> localized(R.string.service_status_sheet_in_progress)
    "verifying" -> localized(R.string.service_status_sheet_verifying)
    else -> s
}

/** 右侧面板底部“服务状态”按钮打开：小助手查了哪几家官方状态页，一次性全部列出来 */
@Composable
internal fun ServiceStatusSheet(client: HelperClient, theme: Theme, onDone: () -> Unit) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var report by remember { mutableStateOf<ServiceStatusReport?>(null) }
    var loading by remember { mutableStateOf(false) }
    var failed by remember { mutableStateOf(false) }
    val services = report?.services ?: client.snapshot.serviceStatus ?: emptyList()

    suspend fun load(force: Boolean) {
        loading = true
        try {
            val r = client.fetchStatus(force)
            if (r != null) {
                report = r
                failed = false
                Haptics.detent()
            } else {
                failed = true
            }
        } finally {
            loading = false
        }
    }
    LaunchedEffect(Unit) { load(false) }

    var footer = localized(R.string.service_status_sheet_data_comes_from_each_provider_s_public)
    val a = client.snapshot.activeRefreshMinutes
    val m = client.snapshot.refreshMinutes
    if (a != null && m != null) {
        footer += if (a < m) localized(R.string.service_status_sheet_ai_is_working_on_your_computer_so, a, m) else localized(R.string.service_status_sheet_quotas_refresh_every_min_speeding_up_to, m)
    }
    (report?.let { parseIsoDate(it.checkedAt) } ?: services.mapNotNull { parseIsoDate(it.checkedAt) }.maxOrNull())?.let {
        footer += localized(R.string.service_status_sheet_last_checked, Fmt.ago(it))
    }

    SheetPage(localized(R.string.service_status_sheet_service_status), onDone) {
        SheetSection(footer = footer) {
            val bad = services.filter { it.level != "ok" && it.level != "unknown" }
            val unknown = services.filter { it.level == "unknown" }
            val worst = services.maxByOrNull { it.rank }?.level ?: "unknown"
            SheetRow {
                Ic(statusIcon(worst), statusColor(worst, theme), 28.dp)
                Spacer(Modifier.width(12.dp))
                Column(Modifier.padding(vertical = 4.dp), verticalArrangement = Arrangement.spacedBy(3.dp)) {
                    Text(
                        if (bad.isEmpty()) (if (services.isEmpty()) localized(R.string.service_status_sheet_not_checked_yet) else localized(R.string.service_status_sheet_all_checked_services_are_normal)) else localizedQuantity(R.plurals.service_status_sheet_services_have_issues, bad.size, bad.size),
                        color = Sheet.text, fontSize = 17.sp, fontWeight = FontWeight.SemiBold,
                    )
                    Text(
                        localizedQuantity(R.plurals.service_status_sheet_services_checked, services.size, services.size) + (if (unknown.isEmpty()) "" else localized(R.string.service_status_sheet_unavailable, unknown.size)),
                        color = Sheet.dim, fontSize = 15.sp,
                    )
                }
            }
            RowDivider()
            SheetRow({ if (!loading) scope.launch { load(true) } }) {
                Text(localized(R.string.service_status_sheet_check_again), color = if (loading) Sheet.dim else Sheet.accent, fontSize = 16.sp)
                Spacer(Modifier.weight(1f))
                if (loading) CircularProgressIndicator(Modifier.size(18.dp), color = Sheet.dim, strokeWidth = 2.dp)
            }
        }
        for (s in services) {
            SheetSection { ServiceRows(s, theme) { runCatching { context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(s.url))) } } }
        }
        if (failed && services.isEmpty()) {
            SheetSection { SheetRow { Footnote(localized(R.string.service_status_sheet_the_helper_on_your_computer_is_outdated)) } }
        }
    }
}

@Composable
private fun ServiceRows(s: ServiceStatus, theme: Theme, onOpen: () -> Unit) {
    val color = statusColor(s.level, theme)
    SheetRow {
        Row(verticalAlignment = Alignment.Top) {
            Ic(statusIcon(s.level), color, 22.dp)
            Spacer(Modifier.width(10.dp))
            Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Text(s.name, color = Sheet.text, fontSize = 17.sp, fontWeight = FontWeight.SemiBold)
                Text(s.summary, color = if (s.level == "ok") Sheet.dim else color, fontSize = 15.sp)
                s.error?.let { Text(it, color = Sheet.dim, fontSize = 12.sp) }
            }
        }
    }
    for (c in s.components) {
        RowDivider()
        SheetRow(minHeight = 40.dp) {
            Text(c.name, color = Sheet.text, fontSize = 15.sp, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
            Spacer(Modifier.width(12.dp))
            Text(
                componentText(c.status), fontSize = 15.sp,
                color = if (c.status == "operational") Sheet.dim else statusColor(if (c.status == "degraded_performance") "minor" else "major", theme),
            )
        }
    }
    for (i in s.incidents) {
        RowDivider()
        SheetRow {
            Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Ic(Icons.Outlined.OfflineBolt, color, 18.dp)
                    Spacer(Modifier.width(6.dp))
                    Text(i.name, color = Sheet.text, fontSize = 15.sp, fontWeight = FontWeight.SemiBold)
                }
                Text("${incidentStatusText(i.status)} · ${Fmt.ago(parseIsoDate(i.updatedAt))}", color = Sheet.dim, fontSize = 12.sp)
                i.update?.let { Text(it, color = Sheet.dim, fontSize = 12.sp, maxLines = 4, overflow = TextOverflow.Ellipsis) }
            }
        }
    }
    if (s.url.isNotEmpty()) {
        RowDivider()
        SheetRow(onOpen, minHeight = 40.dp) { Text(localized(R.string.service_status_sheet_open_official_status_page), color = Sheet.accent, fontSize = 15.sp) }
    }
}
