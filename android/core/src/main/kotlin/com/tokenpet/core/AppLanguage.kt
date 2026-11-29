package com.tokenpet.core

import android.app.LocaleManager
import android.content.Context
import android.content.res.Configuration
import android.content.res.Resources
import android.os.Build
import android.os.LocaleList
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
        val manager = manager(app)
        selectedLocale = if (manager != null) {
            manager.applicationLocales[0] ?: manager.systemLocales[0]
        } else {
            when (savedChoice(app)) {
                "zh" -> Locale.SIMPLIFIED_CHINESE
                "en" -> Locale.ENGLISH
                else -> Resources.getSystem().configuration.locales[0]
            }
        }
    }

    /** 用户在设置里选的语言："auto" 跟随系统，"zh" 简体中文，"en" English */
    val choice: String
        get() {
            val app = application ?: return "auto"
            val manager = manager(app) ?: return savedChoice(app)
            // 安卓 13 起和系统「应用语言」是同一个开关，在系统里改的这里也能看到
            val l = manager.applicationLocales[0] ?: return "auto"
            return if (l.language.startsWith("zh")) "zh" else "en"
        }

    /**
     * 改语言。安卓 13 起交给系统（系统会重建页面，并和系统设置里的「应用语言」同步）；
     * 更早的版本自己存下来，返回 true 表示调用方要自己重建页面
     */
    fun choose(value: String): Boolean {
        val app = checkNotNull(application)
        val manager = manager(app)
        if (manager != null) {
            manager.applicationLocales = when (value) {
                "zh" -> LocaleList.forLanguageTags("zh-Hans")
                "en" -> LocaleList.forLanguageTags("en")
                else -> LocaleList.getEmptyLocaleList()
            }
            refreshLocale()
            return false
        }
        app.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putString(KEY, value).apply()
        refreshLocale()
        return true
    }

    private fun manager(app: Context): LocaleManager? =
        if (Build.VERSION.SDK_INT >= 33) app.getSystemService(LocaleManager::class.java) else null

    private fun savedChoice(app: Context): String =
        app.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(KEY, null) ?: "auto"

    private const val PREFS = "language"
    private const val KEY = "choice"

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
