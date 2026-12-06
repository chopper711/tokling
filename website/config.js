// 官网的可改配置：下载地址、外观解锁价格、开源地址都在这里，改完刷新页面即可。
window.TOKENPET_CONFIG = {
  version: "1.1.3",

  // 下载地址。留空的平台按钮会显示“即将开放”，填上地址后自动变成可点的下载按钮。
  // 安装包放在 GitHub Releases（scripts/publish.sh release 上传），这里写 Release 的下载地址。
  downloads: {
    ios: "https://apps.apple.com/app/id6840631719",  // App Store 链接（不带地区，苹果按访问者所在区跳转）
    android: "https://github.com/chopper711/tokling/releases/download/v1.1.0/Tokling-Android-1.1.0.apk",  // 签名安装包直接下载；以后上 Google Play 换成商店链接
    mac: "https://github.com/chopper711/tokling/releases/download/v1.1.3/Tokling-Helper-1.1.3.dmg",
    windows: "https://github.com/chopper711/tokling/releases/download/v1.1.3/Tokling-Windows-1.1.3.zip",
  },
  // true 时安卓按钮显示“从源码编译”（指向 GitHub）；现在有签名安装包，所以是 false
  androidSource: false,

  // “外观全解锁”的一次买断价。留空显示“价格见应用内”。
  looksPrice: "$4.99",
  // 应用里开卖了才改成 true（首发版不卖，和 iOS 的 Entitlements.storeEnabled 一起改）
  looksForSale: false,

  // 猫眼、扫描线、机甲是新加的三种眼型（iOS 端已经做了）。
  // 哪个平台的版本还没带上、暂时不想在官网展示，就改成 false。
  conceptStyles: true,

  // 开源仓库，导航、页脚和“联系”都指向这里
  github: "https://github.com/chopper711/tokling",
};
