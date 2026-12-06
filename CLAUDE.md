# CLAUDE.md

Tokling（2026-11-29 前叫 TokenPet，代码目录、包名、内部编号仍用 tokenpet，界面和商店里一律写 Tokling）：iPhone 横放常亮的“备屏”桌宠。左边是科技感眼睛宠物，右边是 AI 订阅额度面板，省下的钱按 API 价折算；电脑上的 AI 会话完成、等批准时，手机和手表跟着提醒。设计见 `docs/design.md`，任务状态设计见 `docs/superpowers/specs/2026-11-25-session-state-design.md`。

所有回复、文档、注释用简体中文。

## 结构

- `helper/`：电脑小助手（Bun + TypeScript，Mac/Windows 通用）。端口 47615，Bonjour `_tokenpet._tcp`，配置 `~/.tokenpet/config.json`，缓存 `~/.tokenpet/cache/`。会话追踪在 `helper/src/sessions/`。遥控（加密通道、待批准、钩子）在 `helper/src/control/`，能遥控哪些 AI 工具（名字、颜色、命令、ACP 参数、各家的坑）统一写在登记表 `helper/src/control/registry.ts`，手机照小助手下发的名单显示，设计见 `docs/superpowers/specs/2026-11-26-remote-control-design.md`。
- `relay/`：中转服务（Bun），手机出门在外经它连回电脑；小助手这一侧在 `helper/src/relay.ts`。服务器地址、SSH 登录方式、域名只放在仓库根目录的 `relay.local.json`（不进代码仓库，格式见 `relay.local.example.json`）：`desktop/build.sh` 打包时把地址编进小助手，源码直接跑时小助手自己读它，`relay/deploy/deploy.sh` 按它部署。设计见 `docs/superpowers/specs/2026-12-01-relay-design.md`。
- `desktop/`：电脑端安装包。`mac/` 是菜单栏应用（SwiftUI，内嵌编译好的小助手，弹出窗口显示小助手的本机面板 `/ui`）；Windows 由小助手自己起托盘（`helper/src/tray-win.ps1`），左键在托盘上方弹出无边框面板（Edge WebView2，.NET 封装的 3 个 DLL 在 `helper/vendor/webview2/`，编进 exe、启动时解到数据目录；没有 WebView2 运行库时退回 Edge 应用窗口）。`desktop/build.sh` 打 dmg 和 zip。本机面板代码在 `helper/src/panel.ts`。
- `android/`：安卓版（Kotlin + Jetpack Compose，minSdk 26），从 iOS 端移植，功能和文案以 iOS 为准。多模块：`core`（模型、主题、偏好，字段和 `helper/src/types.ts` 对应）、`data`（发现电脑、配对、拉数、会话事件）、`pet`（宠物大脑和渲染）、`notify`（成长、提醒）、`uikit`（表单组件、付费页、Google Play 内购）、`feature-main`（挂机屏和面板）、`feature-settings`（设置、配对、会话页）、`app`（接线）。没有手表端和桌面小组件。
- `ios/`：SwiftUI（iOS 17+），XcodeGen 生成工程（`project.yml`）。目标：TokenPet、TokenPetWatch、TokenPetWatchWidget、TokenPetWidgets。App Group 要写在 `entitlements.properties` 里，只给路径会生成空文件。遥控代码在 `TokenPet/Services/Control*.swift` 和 `TokenPet/App/{Control,Approval,Chat}Views.swift`。

## 常用命令

```bash
cd helper && bun test                      # 小助手测试
cd helper && bun run src/cli.ts serve      # 跑小助手
cd helper && bun run scripts/fake-phone.ts [--port 47699] [--auto allow|deny] [--code 配对码]   # 模拟手机：配对、申请遥控、在终端里批准
cd helper && bun run scripts/fake-phone.ts chat [--tool claude|codex|antigravity|grok|cursor] [--project 名字片段] [--mode ask|edits] [--resume] [--auto allow|deny] [--code 配对码] [--relay]   # 模拟手机发起对话：一行一条消息，/stop 停这一轮，/quit 退出；--resume 接着聊已有会话；--relay 经中转连
cd relay && bun test                       # 中转测试
relay/deploy/deploy.sh                     # 部署中转到服务器
cd ios && xcodegen                         # 改了 project.yml 后重新生成工程
desktop/build.sh [mac|win]                 # 打电脑端安装包 → desktop/dist/（版本号只改 helper/package.json）

# 模拟器（iPhone 17 Pro）
cd ios && xcodebuild -project TokenPet.xcodeproj -scheme TokenPet -destination 'id=C897EC8F-64BF-4165-A0DD-309074DA9926' -derivedDataPath build build

# 真机：编译 → 安装 → 启动
cd ios && xcodebuild -project TokenPet.xcodeproj -scheme TokenPet -destination 'id=00008130-0002292E1404001C' -derivedDataPath build -allowProvisioningUpdates build
xcrun devicectl device install app --device 1725C3EA-0D1F-5574-9643-2E7EF1E7B3B4 ios/build/Build/Products/Debug-iphoneos/TokenPet.app
xcrun devicectl device process launch --device 1725C3EA-0D1F-5574-9643-2E7EF1E7B3B4 com.tokling.ios

# 真手表（Series 9）：要用手表当编译目标，Xcode 才会把手表注册进描述文件；第一次安装偶尔报 IXRemoteErrorDomain 6，再装一次就好
cd ios && xcodebuild -project TokenPet.xcodeproj -scheme TokenPetWatch -destination 'id=00008310-000512EC1A98A01E' -derivedDataPath build -allowProvisioningUpdates build
xcrun devicectl device install app --device 7658687F-E5F4-5708-BDFB-5240F260E6B7 ios/build/Build/Products/Debug-watchos/TokenPetWatch.app
xcrun devicectl device process launch --device 7658687F-E5F4-5708-BDFB-5240F260E6B7 com.tokling.ios.watchkitapp
```

手表连不上电脑时：Xcode 27 的设备窗口是独立的 Device Hub（`Window → Devices and Simulators`），点左上角 `+` 选第一个图标，显示 “Waiting to pair” 时到手表「设置 → 隐私与安全性 → 开发者模式」打开并配对。图文说明见 `docs/guides/watch-dev-mode/`。

小助手版本检查：手机端要求的最低版本是 `Snapshot.minHelperVersion`（iOS `Models.swift`）/ `MIN_HELPER_VERSION`（安卓 `core/Models.kt`），手机用到小助手新接口时两边一起调高。小助手查新版本读 `latest.json`（格式见 `helper/src/update.ts`），地址 `DEFAULT_UPDATE_URL` 指向官网 `https://chopper711.github.io/tokling/helper/latest.json`（官网源文件在 `website/`；发版时把安装包放进 `website/downloads/`（不进 git）、改 `website/helper/latest.json` 和 `website/config.js` 的版本号，再跑 `scripts/publish.sh site` 推到公开仓库 `chopper711/tokling` 的 `gh-pages` 分支）。代码开源（MIT），公开仓库的 `main` 只放快照、不带本地历史：`scripts/publish.sh code "说明"`，要求工作区干净；本机测试用环境变量 `TOKENPET_UPDATE_URL` 或配置里的 `updateUrl`。

内购（设计见 `docs/superpowers/specs/2026-12-03-ai-cosplay-design.md`，取代了 2026-11-26 那份）：功能全部免费，没有 Pro；只有一个买断商品“AI 变装”（`com.tokling.ios.cosplay`，$2.99）：电脑上哪个 AI 在干活，宠物就变成那家的装扮。成就奖励（眼睛、主题、饰品）只能靠成就拿，花钱买不到。逻辑在 `ios/TokenPet/Services/Store.swift`，开关在 `ios/Shared/Entitlements.swift`（1.2 起 `storeEnabled = true`），变装选谁在 `ios/TokenPet/Services/CosplayPicker.swift`，装扮画法在 `ios/TokenPet/Pet/CosplayRenderer.swift`（灵动岛的简化版在 `ios/Shared/MiniEyes.swift`）。没配对的演示剧本不看购买状态，免费演示变装。单眼核心 1.2 起下线，存的 `core` 启动时改成 `visor`。安卓暂不做变装，旧的 skins 代码关着，等上 Google Play 再做。以后的订阅只管离开局域网的远程推送，还没做。本地商品配置 `ios/Products.storekit` 只在从 Xcode 运行或跑测试时生效。调试时用启动参数 `-cosplay.override 1` 强制开启变装（只在 Debug 生效，带参数启动一次就记住，传 0 关掉；真机：`xcrun devicectl device process launch --terminate-existing --device 1725C3EA-0D1F-5574-9643-2E7EF1E7B3B4 com.tokling.ios -- -cosplay.override 1`）。跑测试：把上面模拟器那条命令末尾的 `build` 换成 `test`。

安卓（要 JDK 17 或 21；Gradle 输出要重定向到文件，直接接管道会让命令不返回）：

```bash
cd android && export JAVA_HOME=$(/usr/libexec/java_home -v 21)
./gradlew :app:assembleDebug > /tmp/tp.log 2>&1 </dev/null      # 打调试包 → app/build/outputs/apk/debug/
./gradlew testDebugUnitTest > /tmp/tp.log 2>&1 </dev/null       # 单元测试（data、notify）
ANDROID_SDK_ROOT=~/Library/Android/sdk ~/Library/Android/sdk/emulator/emulator -avd Sbc_API_35   # 模拟器（Medium_Phone 那台缺镜像）
adb install -r app/build/outputs/apk/debug/app-debug.apk
adb shell am start -n com.tokenpet.app/.MainActivity --ez skins.override true --es open settings
```

安卓启动参数只在调试包里有用：`skins.override` 强制解锁外观，`theme`、`petStyle` 换外观，`open` 取 `settings`、`sessions`、`moods`、`share` 直接打开对应页面。

耗电：模拟器用 CPU 模拟显卡，CPU 读数不能代表真机，要在真机上量。调试包带启动参数 `-cpuMeter 1`，每 10 秒往控制台打一行 `CPUMETER xx%`（本进程 CPU），用 `xcrun devicectl device process launch --console --terminate-existing --device 1725C3EA-0D1F-5574-9643-2E7EF1E7B3B4 com.tokling.ios -- -cpuMeter 1` 看；手机走无线连接时 Instruments 常连不上，靠它对比改动前后。主屏一直在动的东西别用 SwiftUI 的 `repeatForever` 或 `.animation` 时间表（会让整个窗口按屏幕刷新率重算），宠物和 HUD 放在 `IsolatedHost` 里单独刷新，小动画交给 Core Animation（见 `PulseDot`）。

模拟器截图是竖屏，`sips -r -90` 转成横屏再看。分享页截图用 `-openShare YES -shareKind saved|appetite|profile`。改偏好测试用启动参数（`-key value`），`simctl spawn defaults` 写不到 App 的容器里。没配对电脑的演示模式里（已配对的设备带 `-demoSessions 1` 也算）能看到遥控的假数据：会话列表里有一个假对话，剧本演到“等批准”那段（启动后约 13～21 秒）会出现一张待批准卡片，操作都只改本地；调试包加 `-open sessions|chat|newchat|control` 直接打开会话列表、对话页、新对话、遥控设置页。

## 现状（2026-11-25）

- 签名用公司开发者账号（组织，中国大陆，Team 9KA8KB3YAM，2026-11-28 已续费）。iOS 包名是 `com.tokling.ios`（2026-11-29 上架前从 com.tokenpet.ios 改过来），App Group 是 `group.com.tokling.ios`。安卓包名仍是 `com.tokenpet.app`。内购商品 ID：iOS `com.tokling.ios.skins`，安卓 `com.tokenpet.app.skins`。推送还没开。
- 上架计划：用公司账号，首发不选中国大陆（备案、ICP 证、AI 内容审核风险），先上海外地区。
- 离开电脑也要收到提醒：走苹果推送 + 中转服务器（香港/海外地域，不用备案，需域名和 HTTPS）。
- 2026-11-26 已升级 Xcode 27.2，真机手表（watchOS 27.2.1）能装能跑。（以前用免费团队时签名 7 天过期，换公司账号后没这个限制。）
