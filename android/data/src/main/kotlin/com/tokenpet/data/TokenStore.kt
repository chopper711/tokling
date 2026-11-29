package com.tokenpet.data

import android.content.Context
import android.content.SharedPreferences

/**
 * 存令牌和 API Key（对应 iOS 的 Keychain）：单独一个 SharedPreferences 文件，只有本应用读得到。
 * HelperClient 创建时会初始化；在那之前就要用 DirectBalance 的话先调 TokenStore.init(context)。
 */
object TokenStore {
    private const val FILE = "tokenpet.tokens"
    private var sp: SharedPreferences? = null

    fun init(context: Context) {
        if (sp == null) sp = context.applicationContext.getSharedPreferences(FILE, Context.MODE_PRIVATE)
    }

    fun set(value: String, account: String) {
        sp?.edit()?.putString(account, value)?.apply()
    }

    fun get(account: String): String? = sp?.getString(account, null)

    fun delete(account: String) {
        sp?.edit()?.remove(account)?.apply()
    }
}
