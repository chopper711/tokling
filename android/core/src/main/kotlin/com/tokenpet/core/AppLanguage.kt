package com.tokenpet.core

import android.app.LocaleManager
import android.content.Context
import android.content.res.Configuration
import android.content.res.Resources
import android.os.Build
import java.text.NumberFormat
import java.util.Locale

object AppLanguage {
    private var application: Context? = null
    @Volatile private var selectedLocale: Locale? = null
    private lateinit var english: Context
    private lateinit var chinese: Context

    // JVM 单测从同一套 XML 读取资源，无需启动 Android。
    private var testStrings: ((Int, Int?) -> String)? = null

    fun initialize(context: Context) {
        val app = context.applicationContext
        english = app.createConfigurationContext(Configuration().apply { setLocale(Locale.ENGLISH) })
        chinese = app.createConfigurationContext(Configuration().apply { setLocale(Locale.SIMPLIFIED_CHINESE) })
        application = app
        refreshLocale()
    }

    fun refreshLocale() {
        val app = checkNotNull(application)
        // 显式读取语言首选项，避免资源匹配把列表里的第二语言提前。
        val manager = if (Build.VERSION.SDK_INT >= 33) app.getSystemService(LocaleManager::class.java) else null
        selectedLocale = if (Build.VERSION.SDK_INT >= 33 && manager != null) {
            manager.applicationLocales[0] ?: manager.systemLocales[0]
        } else {
            Resources.getSystem().configuration.locales[0]
        }
    }

    val locale: Locale get() = selectedLocale ?: Locale.getDefault()

    val tag: String get() = if (locale.language.startsWith("zh")) "zh" else "en"

    private val strings: Context get() = if (tag == "zh") chinese else english

    internal fun text(id: Int, quantity: Int? = null): String = testStrings?.invoke(id, quantity)
        ?: if (quantity == null) strings.getString(id) else strings.resources.getQuantityString(id, quantity)

    fun number(value: Number): String = NumberFormat.getNumberInstance(locale).format(value)
}

/** 给界面和后台共用，按调用时的应用语言解析资源。 */
fun localized(id: Int, vararg args: Any?): String {
    val text = AppLanguage.text(id)
    if (args.isEmpty()) return text
    return String.format(AppLanguage.locale, text, *localizedArgs(args))
}

fun localizedQuantity(id: Int, quantity: Int, vararg args: Any?): String =
    String.format(AppLanguage.locale, AppLanguage.text(id, quantity), *localizedArgs(args))

private fun localizedArgs(args: Array<out Any?>): Array<Any?> =
    args.map { if (it is Number) AppLanguage.number(it) else it }.toTypedArray()
