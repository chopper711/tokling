package com.tokenpet.uikit

import com.tokenpet.core.localized
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.systemBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.Text
import androidx.activity.compose.BackHandler
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.tokenpet.core.hex

/** 设置、付费页这类“表单页”的统一样式：深色底、圆角分组，对应 iOS 的 Form */
object Sheet {
    val bg = hex(0x1C1C1E)
    val group = hex(0x2C2C2E)
    val text = Color.White
    val dim = hex(0x98989F)
    val line = hex(0x3A3A3C)
    val accent = hex(0x0A84FF)
    val red = hex(0xFF453A)
    val green = hex(0x30D158)
    val orange = hex(0xFF9F0A)
    val proGradient = Brush.horizontalGradient(listOf(hex(0xFFD84A), hex(0xFF8A3D)))
}

/** 表单在宽窗口居中显示，系统返回键等于点“完成”。 */
@Composable
fun SheetPage(title: String, onDone: () -> Unit, doneLabel: String = localized(R.string.kit_done), content: @Composable ColumnScope.() -> Unit) {
    BackHandler(onBack = onDone)
    Column(Modifier.fillMaxSize().background(Sheet.bg).systemBarsPadding(), horizontalAlignment = Alignment.CenterHorizontally) {
        Box(Modifier.fillMaxWidth().height(52.dp).padding(horizontal = 16.dp)) {
            Text(title, color = Sheet.text, fontSize = 17.sp, fontWeight = FontWeight.SemiBold, modifier = Modifier.align(Alignment.Center))
            Text(
                doneLabel, color = Sheet.accent, fontSize = 16.sp, fontWeight = FontWeight.SemiBold,
                modifier = Modifier.align(Alignment.CenterEnd).clip(RoundedCornerShape(8.dp)).clickable(onClick = onDone).padding(8.dp),
            )
        }
        Column(
            Modifier.widthIn(max = 560.dp).fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = 16.dp).padding(bottom = 32.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
            content = content,
        )
    }
}

/** 一组设置项：可选的小标题、圆角卡片、可选的脚注 */
@Composable
fun SheetSection(header: String? = null, footer: String? = null, content: @Composable ColumnScope.() -> Unit) {
    Column(Modifier.padding(top = 10.dp)) {
        if (header != null) Text(header, color = Sheet.dim, fontSize = 13.sp, modifier = Modifier.padding(start = 14.dp, bottom = 6.dp))
        Column(Modifier.fillMaxWidth().clip(RoundedCornerShape(14.dp)).background(Sheet.group), content = content)
        if (footer != null) Text(footer, color = Sheet.dim, fontSize = 12.sp, lineHeight = 17.sp, modifier = Modifier.padding(start = 14.dp, end = 14.dp, top = 6.dp))
    }
}

/** 一行：左边内容，右边内容；可点 */
@Composable
fun SheetRow(onClick: (() -> Unit)? = null, minHeight: Dp = 48.dp, content: @Composable RowScope.() -> Unit) {
    Row(
        Modifier.fillMaxWidth().heightIn(min = minHeight).let { if (onClick != null) it.clickable(onClick = onClick) else it }
            .padding(horizontal = 14.dp, vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
        content = content,
    )
}

@Composable
fun RowDivider() = HorizontalDivider(color = Sheet.line, thickness = 0.5.dp, modifier = Modifier.padding(start = 14.dp))

/** 左标题右数值，对应 iOS 的 LabeledContent */
@Composable
fun LabeledRow(label: String, value: String, onClick: (() -> Unit)? = null, chevron: Boolean = onClick != null, labelColor: Color = Sheet.text) {
    SheetRow(onClick) {
        Text(label, color = labelColor, fontSize = 16.sp)
        Spacer(Modifier.weight(1f).width(12.dp))
        Text(value, color = Sheet.dim, fontSize = 15.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
        if (chevron) Text("  ›", color = Sheet.dim, fontSize = 18.sp)
    }
}

/** 带开关的一行 */
@Composable
fun ToggleRow(label: String, checked: Boolean, onChange: (Boolean) -> Unit) {
    SheetRow({ onChange(!checked) }) {
        // 标题和小标占满左边，开关靠右；标题长了在自己这块里折行
        Row(Modifier.weight(1f).padding(end = 12.dp), verticalAlignment = Alignment.CenterVertically) {
            Text(label, color = Sheet.text, fontSize = 16.sp, modifier = Modifier.weight(1f, fill = false))
        }
        Switch(checked, onCheckedChange = onChange, colors = SwitchDefaults.colors(checkedTrackColor = Sheet.green, checkedThumbColor = Color.White))
    }
}

/** 一段次要说明文字 */
@Composable
fun Footnote(text: String, color: Color = Sheet.dim, modifier: Modifier = Modifier) =
    Text(text, color = color, fontSize = 13.sp, lineHeight = 18.sp, modifier = modifier)
