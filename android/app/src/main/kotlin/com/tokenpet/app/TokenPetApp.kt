package com.tokenpet.app

import android.app.Application
import android.content.res.Configuration
import com.tokenpet.core.AppLanguage
import com.tokenpet.core.Prefs
import com.tokenpet.data.TokenStore
import com.tokenpet.notify.SessionAlerts
import com.tokenpet.pet.Haptics
import com.tokenpet.uikit.Store

class TokenPetApp : Application() {
    override fun onCreate() {
        super.onCreate()
        AppLanguage.initialize(this)
        // 顺序有讲究：偏好最先，其余模块初始化时都要读它
        Prefs.init(this)
        TokenStore.init(this)
        Haptics.init(this)
        SessionAlerts.registerDefaults()
        Store.start(this)
    }

    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        AppLanguage.refreshLocale()
    }
}
