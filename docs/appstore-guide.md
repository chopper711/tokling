# iOS 上架操作指南（Tokling 首发）

按顺序做。每一步要填的文字都在 `docs/appstore.md` 里，直接复制。标了「你来」的步骤要账号持有人本人登录操作；其余的告诉我，我来做。

## 第 0 步：账号（已完成）

公司账号（Team 9KA8KB3YAM）2026-11-28 已续费。首发不卖东西，App Store Connect →「协议、税务和银行业务」里只要《免费 App 协议》是生效状态就行，付费协议、税务和银行信息先不用填。

## 第 1 步：签名切到公司团队（已完成）

2026-11-29 已用公司团队自动签名归档成功，下面这些都已在公司团队下注册好：

- App ID：`com.tokling.ios`、`com.tokling.ios.watchkitapp`、`com.tokling.ios.watchkitapp.complications`、`com.tokling.ios.widgets`
- App Group：`group.com.tokling.ios`

这些编号是内部用的，用户看不到，所以不用跟着改成 tokling。

## 第 2 步：在 App Store Connect 建 App（已完成，Apple ID 6840631719）

App Store Connect →「App」→ 左上角「+」→「新建 App」：

| 项 | 填 |
|---|---|
| 平台 | iOS |
| 名称 | `Tokling: AI Quota Desk Pet` |
| 主要语言 | 英语（美国） |
| 套装 ID | 下拉选 `com.tokling.ios` |
| SKU | `tokling-ios` |
| 用户访问权限 | 完全访问权限 |

名称如果提示已被占用，按顺序试：`Tokling: AI Usage Pet` → `Tokling - AI Quota Pet` → `Tokling AI Desk Pet`。建好以后名字就归你了，别人用不了。

## 第 3 步：填商店资料（已完成）

2026-11-29 三种语言资料、类别、年龄分级（4+）、价格（免费）、销售地区（去掉中国大陆，174 个）、版权、审核备注和联系人都已填好，隐私答卷（不收集数据）已发布，构建版本 2 已选上。

下面是原始清单，留作以后改版时参考：

1. 左侧「App 信息」：副标题、类别（开发者工具 / 效率）、内容版权、年龄分级问卷。
2. 右上角语言菜单里加「简体中文」和「繁體中文」两种本地化，每种语言分别填名称、副标题、宣传文本、描述、关键词。
3. 「App 隐私」：填隐私政策网址，问卷选「不收集数据」。
4. 「价格与销售范围」：免费；销售范围里把**中国大陆**去掉。
5. 版本页（1.0 准备提交）：描述、关键词、技术支持网址、营销网址、审核备注、联系信息。

## 第 4 步：截图（已传）

苹果现在必传的是 6.3 英寸（1206×2622 / 2622×1206），6.9 英寸变成可选。已把截图缩放成 6.3 英寸放在 `desktop/dist/appstore-6.3/`（不进 git）并传好：英文传 en，简体和繁体都传 zh；手表传 7、8 号。

2026-11-29 已按新名字重拍（旧的那套带 TOKENPET 字样，留在 `desktop/dist/appstore-tokenpet-old/`，别传错）。苹果要求的尺寸：

| 设备 | 尺寸 | 数量 |
|---|---|---|
| iPhone 6.9 英寸（必需，其余尺寸苹果自动缩放） | 1320×2868 竖屏或 2868×1320 横屏 | 3～10 张 |
| Apple Watch（App 带手表端，必需） | 任选一种，比如 Series 11 46mm：416×496 | 1～10 张 |

英文和中文各一套，放在 `desktop/dist/appstore/`（不进 git）：`en-*` 传到英语页面，`zh-*` 传到简体中文页面，繁体中文先用简体那套。iPhone 传 1～6 号，手表传 7、8 号。顺序就是文件名的编号，第一张横屏首页最抓眼球。

## 第 5 步：官网先更新（已完成）

审核员会点隐私政策和技术支持网址。新名字的官网要先发布到 GitHub Pages（`scripts/publish.sh site`），不然审核员看到的还是 TokenPet，名字对不上，可能被打回。

## 第 6 步：打包上传（构建版本 3 已上传，2026-11-30）

命令行上传：`xcodebuild -exportArchive`，ExportOptions 用 `method=app-store-connect`、`destination=upload`。以后再传：

1. 把 `ios/project.yml` 的 `CURRENT_PROJECT_VERSION` 加 1（每次上传都要比上一次大），`MARKETING_VERSION` 保持 1.0。
2. Xcode → Product → Archive（目标选 Any iOS Device）→ Distribute App → App Store Connect → Upload。
3. 上传后约 10～30 分钟，App Store Connect 的 TestFlight 页面能看到这个构建版本。

## 第 7 步：TestFlight 真机走一遍（你来）

TestFlight 里把自己加成内部测试员，手机装 TestFlight 应用后安装 Tokling，重点看：

- 桌面图标下面的名字是 Tokling，手表上也是
- 没配对电脑时的演示模式：首页、对话、约 20 秒后出现的待批准卡片
- 配对自己的电脑：额度、提醒、批准

## 第 8 步：提交审核（2026-11-29 用构建版本 2 提交；2026-11-30 撤回后换成构建版本 3 重新提交，带手动选语言；发布方式是过审后自动上架）

1. 版本页「构建版本」里选刚上传的那个。
2. 「版本发布」选**手动发布**，过审后自己点发布，方便和官网、视频同一天上线。
3. 点「添加以供审核」→「提交」。一般 1～3 天出结果，结果会发到账号邮箱。

## 常见被拒原因和应对

| 被拒理由 | 应对 |
|---|---|
| 2.1 审核员用不了（需要配套硬件或软件） | 审核备注里已经写了演示模式。还被拒就在回复里附一段录屏：演示模式的首页 → 对话 → 待批准卡片 |
| 2.3.7 关键词含他人商标 | 把三份关键词里的 claude、codex、antigravity 删掉，换成 limit、tracker 这类词，重新提交（只改资料不用重新上传构建版本） |
| 5.1.1 隐私 / 本地网络权限说明 | 权限说明已经写明“只用来找你自己的电脑”，在回复里再解释一遍 |
| 4.2 功能太少 | 回复里说明手表端、小组件、遥控批准、对话这些原生功能 |

## 上架以后

- 把 App Store 链接填进 `website/config.js` 的 `downloads.ios`，再发一次官网。
- 下一版小助手打包时，安装包会叫 `Tokling-Helper-版本.dmg` / `Tokling-Windows-版本.zip`，`website/config.js` 里的下载地址要跟着改。
