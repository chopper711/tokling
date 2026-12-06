package com.tokenpet.featuresettings

import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.foundation.pager.rememberPagerState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.Lock
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.tokenpet.core.PetStyle
import com.tokenpet.core.Theme
import com.tokenpet.core.localized
import com.tokenpet.pet.Haptics
import com.tokenpet.pet.PetBrain
import com.tokenpet.pet.PetView
import com.tokenpet.pet.Vec
import com.tokenpet.uikit.Sheet
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.launch
import kotlin.math.abs

/**
 * 设置页的眼睛选择：横着滑，一次停一张。中间那张放大、会动；两边缩小变暗、静止。
 * 滑动只是预览，点中间那张才算选中（画勾 + 震一下 + 宠物开心）。和 iOS 的 StyleCarousel 一致，安卓没有变装预览条。
 */
@Composable
internal fun StyleCarousel(
    styleRaw: String,
    theme: Theme,
    /** 被子页面盖住时不画 */
    live: Boolean,
    isOpen: (PetStyle) -> Boolean,
    isKept: (PetStyle) -> Boolean,
    onPick: (PetStyle) -> Unit,
    onLocked: (PetStyle) -> Unit,
) {
    val styles = PetStyle.entries
    val pager = rememberPagerState(initialPage = styles.indexOf(PetStyle.byRaw(styleRaw)).coerceAtLeast(0)) { styles.size }
    val scope = rememberCoroutineScope()
    var pickToken by remember { mutableIntStateOf(0) }
    // 每停到一张新卡片轻震一下（打开时自动停在正在用的那张，不震）
    LaunchedEffect(pager) { snapshotFlow { pager.settledPage }.drop(1).collect { Haptics.detent() } }

    Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
        BoxWithConstraints(Modifier.fillMaxWidth()) {
            val cardW = minOf(220.dp, maxWidth * 0.5f)
            HorizontalPager(
                state = pager,
                contentPadding = PaddingValues(horizontal = (maxWidth - cardW) / 2),
                pageSpacing = 12.dp,
                modifier = Modifier.fillMaxWidth().height(134.dp),
            ) { page ->
                val st = styles[page]
                val open = isOpen(st)
                val kept = isKept(st)
                StyleCard(
                    st, theme, selected = st.raw == styleRaw, animating = live && page == pager.settledPage,
                    live = live, locked = !open && !kept, kept = kept, pickToken = if (st.raw == styleRaw) pickToken else 0,
                    modifier = Modifier.graphicsLayer {
                        val off = ((pager.currentPage - page) + pager.currentPageOffsetFraction).coerceIn(-1f, 1f)
                        val a = abs(off)
                        scaleX = 1f - 0.2f * a
                        scaleY = 1f - 0.2f * a
                        alpha = 1f - 0.45f * a
                        rotationY = 12f * off
                        cameraDistance = 12f * density
                    },
                ) {
                    when {
                        page != pager.currentPage -> scope.launch { pager.animateScrollToPage(page) } // 点旁边那张：先滚过来
                        open || kept -> { onPick(st); pickToken += 1 }
                        else -> { onLocked(st); Haptics.warning() }
                    }
                }
            }
        }
        // 页点：当前位置实心，正在用的那个带外圈
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.Center) {
            styles.forEachIndexed { i, st ->
                Box(Modifier.size(14.dp), contentAlignment = Alignment.Center) {
                    if (st.raw == styleRaw) Box(Modifier.size(11.dp).border(1.2.dp, Sheet.accent, CircleShape))
                    Box(Modifier.size(6.dp).clip(CircleShape).background(if (i == pager.currentPage) Sheet.accent else Sheet.dim.copy(alpha = 0.35f)))
                }
            }
        }
    }
}

/** 一张造型卡片：一只真的会动的小宠物。只有 animating 的那张在动（7 只一起按 30 帧画，滚动会卡） */
@Composable
private fun StyleCard(
    style: PetStyle, theme: Theme, selected: Boolean, animating: Boolean, live: Boolean,
    locked: Boolean, kept: Boolean, pickToken: Int, modifier: Modifier = Modifier, onTap: () -> Unit,
) {
    val brain = remember { PetBrain().apply { ambient = false } }
    val shape = RoundedCornerShape(16.dp)
    val ring = remember { Animatable(1f) }
    val tick = remember { Animatable(1f) }
    LaunchedEffect(pickToken) {
        if (pickToken == 0) return@LaunchedEffect
        // 勾选：圆圈画出来，对勾弹一下，宠物连点两下 = 开心
        Haptics.detent()
        brain.touchDown(Vec.Zero); brain.touchUp(isDrag = false, wasLongPress = false)
        brain.touchDown(Vec.Zero); brain.touchUp(isDrag = false, wasLongPress = false)
        ring.snapTo(0f); tick.snapTo(0f)
        launch { ring.animateTo(1f, tween(250)) }
        kotlinx.coroutines.delay(180)
        tick.animateTo(1f, spring(dampingRatio = 0.45f, stiffness = Spring.StiffnessMedium))
    }
    Column(
        modifier.clickable(interactionSource = null, indication = null, onClick = onTap),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        Box(
            Modifier.fillMaxWidth().height(104.dp).clip(shape)
                .background(Brush.verticalGradient(listOf(theme.bgTop, theme.bgBottom)))
                .border(if (selected) 2.5.dp else 1.dp, if (selected) Sheet.accent else Sheet.dim.copy(alpha = 0.25f), shape),
        ) {
            if (live) PetView(brain, theme, style, modifier = Modifier.fillMaxSize(), fps = 30.0, paused = !animating, motion = false)
            if (locked) {
                Box(Modifier.fillMaxSize().background(Color.Black.copy(alpha = 0.5f)), contentAlignment = Alignment.Center) {
                    Icon(Icons.Filled.Lock, null, tint = Color.White, modifier = Modifier.size(18.dp))
                }
            }
            if (selected) {
                Box(Modifier.align(Alignment.TopEnd).padding(7.dp).size(20.dp), contentAlignment = Alignment.Center) {
                    Box(Modifier.fillMaxSize().graphicsLayer { alpha = ring.value }.clip(CircleShape).background(Sheet.accent))
                    Canvas(Modifier.fillMaxSize()) {
                        drawArc(Color.White, -90f, 360f * ring.value, false, style = Stroke(1.5.dp.toPx()))
                    }
                    Icon(Icons.Filled.Check, null, tint = Color.White,
                        modifier = Modifier.size(12.dp).graphicsLayer { scaleX = tick.value; scaleY = tick.value })
                }
            }
            // 盖一层接住点击：点预览是“选这个造型”，不是逗里面那只
            Box(Modifier.fillMaxSize().clickable(interactionSource = null, indication = null, onClick = onTap))
        }
        Text(
            if (kept) localized(R.string.settings_screen_in_use, style.title) else style.title,
            color = if (selected) Sheet.accent else if (locked) Sheet.dim else Sheet.text, fontSize = 12.sp, maxLines = 1,
            fontWeight = if (selected) FontWeight.Bold else FontWeight.Normal,
        )
    }
}
