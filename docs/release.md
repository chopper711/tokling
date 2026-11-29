# 发版清单（首发）

## 一次性准备（要账号持有人本人操作）

### 1. Mac 小助手：Developer ID 证书 + 公证凭据
- Xcode → Settings → Accounts → 选公司团队 → Manage Certificates → 左下 `+` → **Developer ID Application**。（只有账号持有人 Account Holder 能建。）
- 在 account.apple.com →「登录与安全」→「App 专用密码」生成一个。
- 终端里运行（密码自己输，不要发给别人）：
  ```
  xcrun notarytool store-credentials tokenpet-notary --apple-id <公司开发者账号邮箱> --team-id 9KA8KB3YAM
  ```
- 之后 `desktop/build.sh mac` 会自动正式签名、公证、钉票；没证书或没凭据时退回临时签名并提示。

### 2. Windows 小助手
- 首发不买代码签名证书：用户第一次打开会看到 SmartScreen，手机端和 README 已写了「更多信息 → 仍要运行」。

### 3. 下载地址和自动更新
- 公开仓库 `chopper711/tokling`（MIT 开源）：`main` 放代码快照，`gh-pages` 放官网，安装包放 Releases。仓库 Settings → Pages 的来源选 `gh-pages` 分支、根目录。
- 官网 https://chopper711.github.io/tokling/ ，源文件在 `website/`；隐私政策 `privacy.html`、帮助 `support.html`；自动更新读 `helper/latest.json`。
- 这些地址已写进：iOS `Links.helperDownload`（GuideViews.swift）、小助手 `DEFAULT_UPDATE_URL`（helper/src/update.ts）、安卓 `HELPER_DOWNLOAD_URL`（feature-settings 的 InstallGuide.kt）。

### 4. App Store Connect
- 一步步怎么做见 `docs/appstore-guide.md`，要填的文字见 `docs/appstore.md`。
- 应用对外名字是 Tokling（2026-11-29 从 TokenPet 改名）；套装 ID、App Group、仓库地址、`~/.tokenpet`、Bonjour 服务类型这些内部编号沿用 tokenpet，不改。

### 5. 安卓
- 首发不上 Google Play，随开源代码发布，用户自己从源码编译。
- 发布签名已配好（2026-11-29）：上传密钥 `~/TokenPet-keys/tokenpet-upload.jks`（不在仓库里），别名 `upload`，RSA 4096，有效期 100 年。**这个文件和密码要另外备份**：以后上 Google Play 或发签名安装包都靠它，丢了已装的用户就没法覆盖升级。
- 签名配置读 `android/keystore.properties`（不进 git，公开代码里没有）：
  ```
  storeFile=/Users/liushuai/TokenPet-keys/tokenpet-upload.jks
  storePassword=…
  keyAlias=upload
  keyPassword=…
  ```
  没有这个文件时正式包不签名，别人从源码编译不受影响。
- 打签名包：`cd android && ./gradlew :app:assembleRelease`（安装包 apk）或 `:app:bundleRelease`（以后上 Google Play 用的 aab）。

## 每次发版
1. 版本号：`helper/package.json`（电脑端）、`ios/project.yml` 的 MARKETING_VERSION / CURRENT_PROJECT_VERSION、安卓 `versionName` / `versionCode`。
2. 测试：`cd helper && bun test`；iOS 测试；`cd android && ./gradlew testDebugUnitTest`。
3. `desktop/build.sh` 打包、`cd android && ./gradlew :app:assembleRelease` 打安卓签名包 → 把 dmg / zip / apk（改名 `Tokling-Android-版本.apk`）拷进 `website/downloads/`（只在本机，不进 git）→ `scripts/publish.sh release` 传到 GitHub Releases（标签 `v小助手版本`）→ 改 `website/config.js` 和 `website/helper/latest.json` 里的版本号和下载地址 → `scripts/publish.sh site`。先传 Release 再发网站，不然网站上的下载链接会先坏一会儿。
4. 提交后 `scripts/publish.sh code "版本说明"` 更新公开代码。
5. iOS：Xcode Archive → 上传 → TestFlight 真机走一遍 → 提交审核。
