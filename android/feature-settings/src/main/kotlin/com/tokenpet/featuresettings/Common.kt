package com.tokenpet.featuresettings

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.ui.Alignment
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.AccountBalance
import androidx.compose.material.icons.filled.AccountTree
import androidx.compose.material.icons.filled.AllInclusive
import androidx.compose.material.icons.filled.AutoAwesome
import androidx.compose.material.icons.filled.Bedtime
import androidx.compose.material.icons.filled.Block
import androidx.compose.material.icons.filled.Build
import androidx.compose.material.icons.filled.CalendarMonth
import androidx.compose.material.icons.filled.Description
import androidx.compose.material.icons.filled.Edit
import androidx.compose.material.icons.filled.EmojiEvents
import androidx.compose.material.icons.filled.Headphones
import androidx.compose.material.icons.filled.Language
import androidx.compose.material.icons.filled.Link
import androidx.compose.material.icons.filled.LocalFireDepartment
import androidx.compose.material.icons.filled.Paid
import androidx.compose.material.icons.filled.Payments
import androidx.compose.material.icons.filled.Restaurant
import androidx.compose.material.icons.filled.Search
import androidx.compose.material.icons.filled.SettingsInputAntenna
import androidx.compose.material.icons.filled.Speed
import androidx.compose.material.icons.filled.Star
import androidx.compose.material.icons.filled.Storage
import androidx.compose.material.icons.filled.Terminal
import androidx.compose.material.icons.filled.TripOrigin
import androidx.compose.material.icons.filled.WaterDrop
import androidx.compose.material.icons.filled.Whatshot
import androidx.compose.material.icons.outlined.Cancel
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.MutableState
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshots.SnapshotStateList
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.tokenpet.core.Prefs
import com.tokenpet.uikit.Sheet
import com.tokenpet.uikit.SheetRow
import kotlinx.coroutines.delay
import java.time.Instant

// ---- 页面栈

/**
 * 本模块自己的页面栈：不引导航库，子页面一层层压上来，“完成/返回”弹掉最上面一层。
 * 下面的页面保持在组合里（滚动位置不丢），只是被上面那页盖住。
 */
internal class PageStack<P : Any> {
    val pages: SnapshotStateList<P> = mutableStateListOf()

    /** 每弹掉一页加 1：下面那页的偏好镜像据此重新读一遍（子页面可能改了同一个键） */
    var tick by mutableIntStateOf(0)
        private set

    fun push(p: P) {
        pages.add(p)
    }

    fun pop() {
        if (pages.isNotEmpty()) pages.removeAt(pages.lastIndex)
        tick += 1
    }
}

/** 页面栈的“弹出次数”，偏好镜像用它当失效信号 */
internal val LocalPrefsTick = compositionLocalOf { 0 }

/**
 * 画出根页面和压在上面的子页面。
 * root 的参数 covered：有子页面盖着（根页面里费电的动画可以先停掉）。
 */
@Composable
internal fun <P : Any> PageHost(stack: PageStack<P>, root: @Composable (covered: Boolean) -> Unit, page: @Composable (P) -> Unit) {
    CompositionLocalProvider(LocalPrefsTick provides stack.tick) {
        Box(Modifier.fillMaxSize()) {
            root(stack.pages.isNotEmpty())
            stack.pages.forEachIndexed { i, p ->
                key(i) {
                    // 空的 pointerInput：点到这页的空白处不会漏到下面那页
                    Box(Modifier.fillMaxSize().pointerInput(Unit) {}) { page(p) }
                }
            }
        }
    }
}

// ---- 偏好镜像：Prefs 不是 Compose 状态，页面里用这个包一层，改的时候顺手写回

internal class PrefState<T>(initial: T, private val write: (T) -> Unit) : MutableState<T> {
    private val state = mutableStateOf(initial)
    override var value: T
        get() = state.value
        set(v) {
            state.value = v
            write(v)
        }

    override fun component1(): T = value
    override fun component2(): (T) -> Unit = { value = it }
}

@Composable
internal fun boolPref(key: String, def: Boolean): MutableState<Boolean> {
    val tick = LocalPrefsTick.current
    return remember(key, tick) { PrefState(Prefs.bool(key, def)) { Prefs.set(key, it) } }
}

@Composable
internal fun stringPref(key: String, def: String): MutableState<String> {
    val tick = LocalPrefsTick.current
    return remember(key, tick) { PrefState(Prefs.string(key) ?: def) { Prefs.set(key, it) } }
}

/** 数值类的键可能存成整数也可能存成小数，读的时候不挑类型 */
private fun number(key: String): Number? = runCatching { Prefs.raw.all[key] as? Number }.getOrNull()

@Composable
internal fun doublePref(key: String, def: Double): MutableState<Double> {
    val tick = LocalPrefsTick.current
    return remember(key, tick) { PrefState(number(key)?.toDouble() ?: def) { Prefs.set(key, it) } }
}

@Composable
internal fun intPref(key: String, def: Int): MutableState<Int> {
    val tick = LocalPrefsTick.current
    return remember(key, tick) { PrefState(number(key)?.toInt() ?: def) { Prefs.set(key, it) } }
}

/** 每秒跳一次的当前时间，计时用 */
@Composable
internal fun rememberNow(): Instant {
    var now by remember { mutableStateOf(Instant.now()) }
    LaunchedEffect(Unit) {
        while (true) {
            delay(1000)
            now = Instant.now()
        }
    }
    return now
}

// ---- 表单里的小组件

/** 下拉选择的一行，对应 iOS Form 里的 Picker：左标题，右边当前值，点开是菜单 */
@Composable
internal fun <T> PickerRow(label: String, options: List<Pair<T, String>>, selected: T, onSelect: (T) -> Unit) {
    var open by remember { mutableStateOf(false) }
    SheetRow({ open = true }) {
        Text(label, color = Sheet.text, fontSize = 16.sp, modifier = Modifier.weight(1f, fill = false))
        Spacer(Modifier.weight(1f).width(12.dp))
        Box {
            Text(
                (options.firstOrNull { it.first == selected }?.second ?: "") + "  ⌄",
                color = Sheet.dim, fontSize = 15.sp, maxLines = 1, overflow = TextOverflow.Ellipsis,
            )
            DropdownMenu(open, onDismissRequest = { open = false }, containerColor = Sheet.line) {
                for ((value, name) in options) {
                    DropdownMenuItem(
                        text = {
                            Text(
                                (if (value == selected) "✓ " else "    ") + name, color = Sheet.text, fontSize = 16.sp,
                                fontWeight = if (value == selected) FontWeight.SemiBold else FontWeight.Normal,
                            )
                        },
                        onClick = {
                            open = false
                            if (value != selected) onSelect(value)
                        },
                    )
                }
            }
        }
    }
}

/** 蓝色的文字按钮（对应 iOS 的 borderless 按钮） */
@Composable
internal fun LinkText(text: String, color: Color = Sheet.accent, enabled: Boolean = true, modifier: Modifier = Modifier, onClick: () -> Unit) {
    Text(
        text, color = if (enabled) color else Sheet.dim, fontSize = 15.sp, fontWeight = FontWeight.SemiBold,
        modifier = modifier.clip(RoundedCornerShape(8.dp)).clickable(enabled = enabled, onClick = onClick).padding(horizontal = 6.dp, vertical = 6.dp),
    )
}

/** 步进器：− 数值 ＋ */
@Composable
internal fun StepperRow(label: String, value: Double, range: ClosedFloatingPointRange<Double>, step: Double = 1.0, onChange: (Double) -> Unit) {
    SheetRow {
        Text(label, color = Sheet.text, fontSize = 16.sp, modifier = Modifier.weight(1f))
        Box(Modifier.clip(RoundedCornerShape(8.dp)).background(Sheet.line)) {
            Row {
                StepButton("−", value > range.start) { onChange((value - step).coerceIn(range)) }
                Box(Modifier.size(0.5.dp, 32.dp).background(Sheet.dim.copy(alpha = 0.4f)))
                StepButton("＋", value < range.endInclusive) { onChange((value + step).coerceIn(range)) }
            }
        }
    }
}

@Composable
private fun StepButton(text: String, enabled: Boolean, onClick: () -> Unit) {
    Box(Modifier.size(44.dp, 32.dp).clickable(enabled = enabled, onClick = onClick), contentAlignment = Alignment.Center) {
        Text(text, color = if (enabled) Sheet.text else Sheet.dim.copy(alpha = 0.5f), fontSize = 18.sp)
    }
}

/** 能点进下一页的一行：左标题、右边一小段说明、箭头 */
@Composable
internal fun NavRow(label: String, value: String = "", onClick: () -> Unit) {
    SheetRow(onClick) {
        Text(label, color = Sheet.text, fontSize = 16.sp, modifier = Modifier.weight(1f))
        if (value.isNotEmpty()) {
            Text(
                value, color = Sheet.dim, fontSize = 15.sp, maxLines = 1, overflow = TextOverflow.Ellipsis,
                modifier = Modifier.padding(start = 12.dp).widthIn(max = 210.dp),
            )
        }
        Text("  ›", color = Sheet.dim, fontSize = 18.sp)
    }
}

/** 表单里的输入框：没有边框，跟着分组卡片的底色走 */
@Composable
internal fun SheetTextField(
    value: String,
    onChange: (String) -> Unit,
    placeholder: String,
    modifier: Modifier = Modifier,
    keyboardType: KeyboardType = KeyboardType.Text,
    secret: Boolean = false,
    style: TextStyle = TextStyle(fontSize = 16.sp),
) {
    BasicTextField(
        value, onChange, modifier = modifier, singleLine = true,
        textStyle = style.copy(color = Sheet.text),
        cursorBrush = SolidColor(Sheet.accent),
        keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.None, autoCorrectEnabled = false, keyboardType = keyboardType),
        visualTransformation = if (secret) PasswordVisualTransformation() else VisualTransformation.None,
        decorationBox = { inner ->
            Box(contentAlignment = Alignment.CenterStart) {
                if (value.isEmpty()) Text(placeholder, color = Sheet.dim.copy(alpha = 0.7f), fontSize = style.fontSize, maxLines = 1)
                inner()
            }
        },
    )
}

/** 细进度条 */
@Composable
internal fun ProgressBar(progress: Double, color: Color = Sheet.accent, modifier: Modifier = Modifier) {
    Box(modifier.fillMaxWidth().height(4.dp).clip(RoundedCornerShape(2.dp)).background(Sheet.line)) {
        Box(Modifier.fillMaxWidth(progress.coerceIn(0.0, 1.0).toFloat()).height(4.dp).background(color))
    }
}

internal val Orange = Color(0xFFFF9F0A)

// ---- 图标对照

/** 饰品的图标：Accessory.icon 给的是 Material 图标名 */
internal fun accessoryIcon(name: String): ImageVector = when (name) {
    "Block" -> Icons.Filled.Block
    "SettingsInputAntenna" -> Icons.Filled.SettingsInputAntenna
    "Headphones" -> Icons.Filled.Headphones
    "TripOrigin" -> Icons.Filled.TripOrigin
    "EmojiEvents" -> Icons.Filled.EmojiEvents
    else -> Icons.Filled.Star
}

/** 成就的图标：Badge.symbol 还是 iOS 的 SF Symbol 名，这里换成长得像的 Material 图标 */
internal fun badgeIcon(symbol: String): ImageVector = when (symbol) {
    "link" -> Icons.Filled.Link
    "flame" -> Icons.Filled.LocalFireDepartment
    "fork.knife" -> Icons.Filled.Restaurant
    "dollarsign.circle" -> Icons.Filled.Paid
    "multiply.circle" -> Icons.Outlined.Cancel
    "gauge.with.dots.needle.100percent" -> Icons.Filled.Speed
    "drop" -> Icons.Filled.WaterDrop
    "moon.stars" -> Icons.Filled.Bedtime
    "cylinder.split.1x2" -> Icons.Filled.Storage
    "calendar" -> Icons.Filled.CalendarMonth
    "banknote" -> Icons.Filled.Payments
    "flame.circle" -> Icons.Filled.Whatshot
    "sparkles" -> Icons.Filled.AutoAwesome
    "building.columns" -> Icons.Filled.AccountBalance
    "infinity" -> Icons.Filled.AllInclusive
    else -> Icons.Filled.Star
}

/** 时间线里工具类别的图标 */
internal fun kindIcon(kind: String): ImageVector = when (kind) {
    "read" -> Icons.Filled.Description
    "edit" -> Icons.Filled.Edit
    "shell" -> Icons.Filled.Terminal
    "search" -> Icons.Filled.Search
    "web" -> Icons.Filled.Language
    "agent" -> Icons.Filled.AccountTree
    else -> Icons.Filled.Build
}
