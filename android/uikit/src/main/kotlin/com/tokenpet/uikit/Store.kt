package com.tokenpet.uikit

import com.tokenpet.core.localized
import android.app.Activity
import android.content.Context
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.android.billingclient.api.AcknowledgePurchaseParams
import com.android.billingclient.api.BillingClient
import com.android.billingclient.api.BillingClientStateListener
import com.android.billingclient.api.BillingFlowParams
import com.android.billingclient.api.BillingResult
import com.android.billingclient.api.PendingPurchasesParams
import com.android.billingclient.api.ProductDetails
import com.android.billingclient.api.Purchase
import com.android.billingclient.api.PurchasesUpdatedListener
import com.android.billingclient.api.QueryProductDetailsParams
import com.android.billingclient.api.QueryPurchasesParams
import com.android.billingclient.api.acknowledgePurchase
import com.android.billingclient.api.queryProductDetails
import com.android.billingclient.api.queryPurchasesAsync
import com.tokenpet.core.Prefs
import com.tokenpet.core.Entitlements
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch

/**
 * 内购：功能全部免费，只有一个买断商品“外观全解锁”，和 iOS 端同一套设计（docs/superpowers/specs/2026-11-26-iap-design.md），
 * 这边走 Google Play 结算。有没有买以 Play 返回的购买记录为准，结果写进 Prefs（见 core 的 Entitlements）。
 */
object Store {
    const val SKINS_ID = "com.tokenpet.app.skins"

    /** 商品 ID → 商品（带当地价格）。空的说明还没加载到 */
    var products by mutableStateOf<Map<String, ProductDetails>>(emptyMap())
        private set
    var skins by mutableStateOf(false)
        private set
    /** 正在买哪个商品；"restore" 表示正在恢复购买 */
    var busy by mutableStateOf<String?>(null)
        private set
    /** 商品加载失败（断网、没装 Play 商店、后台还没建商品） */
    var loadFailed by mutableStateOf(false)
        private set
    /** 给用户看的一句话：买不了、已恢复之类 */
    var note by mutableStateOf<String?>(null)
    /** 刚买成功的商品，付费页据此演一下；看完置空 */
    var justBought by mutableStateOf<String?>(null)

    /** 权益变了（买了、退了）时通知界面层：重画主题锁、换回默认外观等 */
    var onChanged: (() -> Unit)? = null

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private var client: BillingClient? = null
    private var started = false
    /** 是不是调试包（强制解锁只在调试包里生效） */
    private var debuggable = false

    private val listener = PurchasesUpdatedListener { result, purchases ->
        scope.launch {
            when (result.responseCode) {
                BillingClient.BillingResponseCode.OK -> {
                    purchases?.forEach { acknowledge(it) }
                    val before = skins
                    refresh()
                    val bought = purchases?.flatMap { it.products }?.firstOrNull()
                    if (bought != null && skins != before) justBought = bought
                    if (purchases?.any { it.purchaseState == Purchase.PurchaseState.PENDING } == true) note = localized(R.string.store_waiting_for_payment_your_purchase_unlocks_automaticall)
                }
                BillingClient.BillingResponseCode.USER_CANCELED -> {}
                BillingClient.BillingResponseCode.ITEM_ALREADY_OWNED -> { refresh(); note = localized(R.string.store_purchase_restored) }
                else -> note = localized(R.string.store_purchase_failed, describe(result))
            }
            busy = null
        }
    }

    /** 应用启动时调一次 */
    fun start(context: Context) {
        skins = Entitlements.skins
        if (started) return
        started = true
        debuggable = context.applicationInfo.flags and android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE != 0
        client = BillingClient.newBuilder(context.applicationContext)
            .setListener(listener)
            .enablePendingPurchases(PendingPurchasesParams.newBuilder().enableOneTimeProducts().build())
            .enableAutoServiceReconnection()
            .build()
        connect {
            scope.launch {
                refresh()
                loadProducts()
            }
        }
        syncDebugOverrides()
    }

    /**
     * 调试用的强制解锁：连不上 Play 时也要生效；没设过就沿用上次的结果。
     * 启动参数改了偏好之后再调一次。
     */
    fun syncDebugOverrides() {
        if (debuggable && Prefs.has("skins.override")) apply(skins = forced("skins.override"))
    }

    private fun connect(then: () -> Unit) {
        val c = client ?: return
        if (c.isReady) { then(); return }
        c.startConnection(object : BillingClientStateListener {
            override fun onBillingSetupFinished(result: BillingResult) {
                if (result.responseCode == BillingClient.BillingResponseCode.OK) then() else loadFailed = true
            }

            override fun onBillingServiceDisconnected() {}
        })
    }

    suspend fun loadProducts() {
        val c = client ?: return
        if (products.isNotEmpty()) return
        if (!c.isReady) { loadFailed = true; return }
        val params = QueryProductDetailsParams.newBuilder().setProductList(
            listOf(SKINS_ID).map {
                QueryProductDetailsParams.Product.newBuilder().setProductId(it).setProductType(BillingClient.ProductType.INAPP).build()
            },
        ).build()
        val r = c.queryProductDetails(params)
        val list = r.productDetailsList.orEmpty()
        products = list.associateBy { it.productId }
        loadFailed = list.isEmpty()
    }

    /** 当地价格，比如 "US$4.99"；还没加载到返回 null */
    fun price(id: String): String? = products[id]?.oneTimePurchaseOfferDetails?.formattedPrice

    fun buy(activity: Activity, id: String) {
        if (busy != null) return
        val c = client
        val product = products[id]
        if (c == null || product == null) { note = localized(R.string.paywall_can_t_buy_right_now_try_again); return }
        busy = id
        note = null
        val params = BillingFlowParams.newBuilder().setProductDetailsParamsList(
            listOf(BillingFlowParams.ProductDetailsParams.newBuilder().setProductDetails(product).build()),
        ).build()
        val r = c.launchBillingFlow(activity, params)
        if (r.responseCode != BillingClient.BillingResponseCode.OK) {
            busy = null
            note = localized(R.string.store_purchase_failed, describe(r))
        }
    }

    fun restore() {
        if (busy != null) return
        busy = "restore"
        scope.launch {
            val ok = refresh()
            note = if (!ok) localized(R.string.store_couldn_t_restore_purchases_can_t_connect) else if (skins) localized(R.string.store_purchases_restored) else localized(R.string.store_no_purchase_found_for_this_google_account)
            busy = null
        }
    }

    /** 按 Play 的购买记录重算一遍。退款、撤销的 Play 不会再返回。连不上返回 false，权益保持上次的结果 */
    suspend fun refresh(): Boolean {
        val c = client
        if (c == null || !c.isReady) return false
        val r = c.queryPurchasesAsync(QueryPurchasesParams.newBuilder().setProductType(BillingClient.ProductType.INAPP).build())
        if (r.billingResult.responseCode != BillingClient.BillingResponseCode.OK) return false
        val owned = mutableSetOf<String>()
        for (p in r.purchasesList) {
            if (p.purchaseState != Purchase.PurchaseState.PURCHASED) continue
            owned += p.products
            acknowledge(p)
        }
        apply(skins = SKINS_ID in owned || forced("skins.override"))
        return true
    }

    /** 买断商品三天内不确认会被 Play 自动退款 */
    private suspend fun acknowledge(p: Purchase) {
        if (p.purchaseState != Purchase.PurchaseState.PURCHASED || p.isAcknowledged) return
        client?.acknowledgePurchase(AcknowledgePurchaseParams.newBuilder().setPurchaseToken(p.purchaseToken).build())
    }

    /** 调试用：`adb shell am start -n com.tokenpet.app/.MainActivity --ez skins.override true` 强制解锁，只在 Debug 包里生效 */
    private fun forced(key: String): Boolean = debuggable && Prefs.bool(key)

    private fun apply(skins: Boolean) {
        val changed = Prefs.bool(Entitlements.SKINS_KEY) != skins
        Prefs.set(Entitlements.SKINS_KEY, skins)
        this.skins = skins
        if (changed) onChanged?.invoke()
    }

    private fun describe(r: BillingResult): String = when (r.responseCode) {
        BillingClient.BillingResponseCode.BILLING_UNAVAILABLE -> localized(R.string.store_google_play_billing_is_unavailable_on_this)
        BillingClient.BillingResponseCode.SERVICE_UNAVAILABLE, BillingClient.BillingResponseCode.NETWORK_ERROR -> localized(R.string.store_couldn_t_connect_to_google_play)
        BillingClient.BillingResponseCode.ITEM_UNAVAILABLE -> localized(R.string.store_this_item_is_currently_unavailable)
        else -> r.debugMessage.ifEmpty { localized(R.string.store_error, r.responseCode) }
    }
}
