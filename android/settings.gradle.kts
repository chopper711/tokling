pluginManagement {
    repositories {
        google()
        mavenCentral()
        gradlePluginPortal()
    }
}
dependencyResolutionManagement {
    repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)
    repositories {
        google()
        mavenCentral()
    }
}
rootProject.name = "TokenPet"
// core：数据模型、主题、格式化、偏好；data：连电脑小助手；pet：宠物大脑和渲染；notify：成长、提醒；
// uikit：表单组件、付费页、内购；feature-main：挂机屏和面板；feature-settings：设置、配对、会话页；app：把它们接起来
include(":core", ":data", ":pet", ":notify", ":uikit", ":feature-main", ":feature-settings", ":app")
