// 官网的可改配置：下载地址、外观解锁价格、开源地址都在这里，改完刷新页面即可。
window.TOKENPET_CONFIG = {
  version: "0.2.0",

  // 下载地址。留空的平台按钮会显示“即将开放”，填上地址后自动变成可点的下载按钮。
  // mac、windows 用相对路径，安装包放在 website/downloads/ 里。
  downloads: {
    ios: "",      // App Store 链接，上架后填
    android: "https://github.com/chopper711/tokenpet",  // 没上 Google Play，按钮显示“从源码编译”；上架后换成商店链接并把 androidSource 改成 false
    mac: "downloads/TokenPet-Helper-0.2.0.dmg",
    windows: "downloads/TokenPet-Windows-0.2.0.zip",
  },
  androidSource: true,

  // “外观全解锁”的一次买断价。留空显示“价格见应用内”。
  looksPrice: "$4.99",
  // 应用里开卖了才改成 true（首发版不卖，和 iOS 的 Entitlements.storeEnabled 一起改）
  looksForSale: false,

  // 猫眼、扫描线、机甲是新加的三种眼型（iOS 端已经做了）。
  // 哪个平台的版本还没带上、暂时不想在官网展示，就改成 false。
  conceptStyles: true,

  // 开源仓库，导航、页脚和“联系”都指向这里
  github: "https://github.com/chopper711/tokenpet",
};
