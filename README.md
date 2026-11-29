# TokenPet

**A desk pet for your AI coding subscriptions.** Put a spare phone on your desk: a pair of glowing eyes on one side, your Claude Code / Codex / Antigravity quota on the other, plus how much your subscriptions saved you at API prices. When the AI on your computer finishes or needs approval, your phone and Apple Watch tap you — and you can approve, or start a chat with Claude Code, Codex or Antigravity, right from the phone.

- Website & downloads: https://chopper711.github.io/tokenpet/
- `helper/` — TokenPet Helper for Mac/Windows (Bun + TypeScript): reads local AI tool usage, talks to the phone over the local network (end-to-end encrypted), drives Claude Code / Codex / Antigravity for remote chats.
- `ios/` — iPhone + Apple Watch app (SwiftUI). `android/` — Android port (Kotlin + Compose). `desktop/` — Mac menu-bar app and installers.
- Design docs (Chinese): `docs/design.md`. Contributor notes: `CLAUDE.md`.
- License: MIT. Not affiliated with Anthropic, OpenAI or Google.

---

手机横放常亮，一只科技感宠物陪你看 AI 订阅用量，顺便告诉你订阅帮你省了多少钱。

- `helper/`：电脑上的小助手（Bun + TypeScript），读本机 Codex / Claude Code / Antigravity 用量和 DeepSeek / Kimi 余额，局域网广播，手机配对后取数据。
- `ios/`：iPhone 应用（SwiftUI），宠物 + 面板 + 震动交互。
- 设计说明：`docs/design.md`

## 电脑端

普通用户装这个，不用碰命令行：

| 系统 | 安装包 | 用法 |
|---|---|---|
| Mac | `TokenPet-Helper-<版本>.dmg` | 拖进“应用程序”，打开后菜单栏出现小眼睛，点开就是控制面板；底部可开“开机自动运行” |
| Windows | `TokenPet-Windows-<版本>.zip` | 解压后双击 `TokenPet.exe`，右下角出现小眼睛托盘图标，第一次会自动弹出控制面板 |

控制面板（两边是同一页，由小助手在 `http://127.0.0.1:47615/ui` 提供，只能本机打开）：已连接的手机、配对码、各家额度、正在跑的 AI 会话、刷新间隔、开机自启。

打包（产物在 `desktop/dist/`）：

```bash
desktop/build.sh            # Mac dmg + Windows zip
desktop/build.sh mac        # 只打 Mac
desktop/build.sh win        # 只打 Windows
```

还没有开发者证书时，Mac 版是本机临时签名：别人下载后第一次要右键“打开”。公司开发者账号续费后换成正式签名并公证。Windows 版没有数字签名，SmartScreen 会提示，点“更多信息 → 仍要运行”。

### 开发时用命令行

```bash
cd helper
bun install
bun run src/cli.ts serve        # 启动；手机点一下这台电脑，电脑上弹框点“允许”就连上
bun run src/cli.ts snapshot     # 打印一次完整数据，检查各家能不能读到
```

打包成单个可执行文件并设成开机自启：

```bash
bun run build:mac               # → dist/tokenpet（Windows：bun run build:win）
./dist/tokenpet install         # 登录后自动运行，日志在 ~/.tokenpet/helper.log
./dist/tokenpet pair            # 备用：生成 6 位配对码（电脑点不到确认框时用）
./dist/tokenpet ui              # 打开本机控制面板
```

其他命令：

```bash
./dist/tokenpet key deepseek sk-xxx     # DeepSeek 余额
./dist/tokenpet key kimi sk-xxx         # Kimi 开放平台余额
./dist/tokenpet key kimi-code xxx       # Kimi Code 会员额度
./dist/tokenpet price antigravity 20    # 手动设订阅月费（美元），用来算"省了多少"
./dist/tokenpet devices                 # 已配对的手机；devices clear 全部清掉
```

注意：
- 第一次读 Claude 额度时，macOS 会弹窗问能不能访问钥匙串里的 "Claude Code-credentials"，点"始终允许"。
- Antigravity 调用它自带的命令行 `agy -p /usage --output-format json` 来读（不跑模型、不耗 token），需要在 Antigravity 里装好命令行工具。
- DeepSeek、Kimi 走官方余额接口；花费按余额下降累计。`tokenpet doctor` 可以逐个核对数据是不是真拿到了。
- 小助手不依赖任何第三方工具。Codex、Claude 的取数方法参考了 CodexBar（MIT），代码是独立实现的。
- 配置和缓存都在 `~/.tokenpet/`。

## 手机端

1. 在 App Store 装 Xcode，打开一次完成组件安装。
2. 打开 `ios/TokenPet.xcodeproj`（改了 `project.yml` 后用 `xcodegen generate` 重新生成）。
3. 选中 TokenPet 目标 → Signing & Capabilities → Team 选你的 Apple ID。
4. iPhone 用数据线连电脑，在 iPhone 上打开 设置 → 隐私与安全性 → 开发者模式。
5. Xcode 顶部选你的 iPhone，点运行。第一次要在 iPhone 的 设置 → 通用 → VPN 与设备管理 里信任开发者。
6. 应用打开后先是演示数据；点右下角设置 → 连接电脑 → 点你的电脑，电脑上弹出确认框点“允许”。

免费 Apple ID 装的应用 7 天后要重新用 Xcode 装一次；付费开发者账号没有这个限制。

## 交互

| 动作 | 宠物 | 震动 |
|---|---|---|
| 单击 | 眨眼、弹一下 | 轻"啵" |
| 双击 | 开心眯眼，冒火花 | 两下上扬 |
| 连点 5 下 | 生气，歪头 | 两下重震 |
| 按住不动 | 被摸舒服，松手冒爱心 | 持续的呼噜 |
| 拖动 | 眼睛跟着手指 | 细小刻度 |
| 来回摸 | 爱心眼 | 心跳 |
| 摇手机 | 转圈眼、头晕 | 一阵乱抖 |
| 倾斜手机 | 往低处看 | — |
| 刷新数据 | 扫描线思考 | 三下轻点 |
| 省的钱变多 | 得意、撒金币 | 叮叮叮升调 |
| 额度超过 85% | 着急冒汗 | 警告 |
| 10 分钟没碰 | 睡着冒 Z，碰一下吓醒 | 惊醒 |
| 卡片左右滑 | — | 卡位 |
| 点额度环 | 环重新跑一遍 | 一串刻度 |
| 点额度环、翻卡片 | 往面板那边看一眼 | — |
| 点省钱金额 | 撒金币 | 叮叮叮 |
| 当天 token 增加 | 数据块飞进来被"吃掉" | 细小刻度 |
| 放着不管 | 每 7～16 秒自己找事做：偷看面板、眨单眼、故障闪、歪头、打哈欠、左右张望、自检扫描 | — |
| 电脑断开 | 眼睛变暗、左右找人、偶尔花屏 | — |

## 挂机屏

- **面板模式**（默认）：左边宠物加一层 HUD（取景框、连接状态、心情、负载、按当天用量起伏的示波器），右边是额度卡片。
- **简洁模式**：点状态栏的 👀 按钮，全屏只剩两只大眼睛；像素 LED 造型会铺满整屏点阵。点右下角的淡色按钮回到面板。
- 设置里可以开关漂浮光点和每 24 秒一次的扫描线。
- 防烧屏：画面每 3 分钟整体挪几个像素；23 点到 7 点自动调暗。

## Apple Watch

iOS 工程里带一个手表应用和表盘小组件，跟着 iPhone 一起安装：

- 手机连上电脑后，会把数据和当前的主题、造型推给手表；手表上点刷新时，由手机去找电脑要新数据。
- 手表上下滑三页：全屏眼睛（点、双击、长按都有反应，转表冠眼睛跟着转），各家额度环，省了多少钱。
- 表盘小组件：圆形、角落、单行、矩形四种，显示最紧张的那个额度还剩多少，以及省了多少钱。

## 分享卡、提醒、小组件、灵动岛、成长（0.3）

- **分享卡**：点面板底部的分享按钮，或长按省钱金额，打开竖屏的分享页。三张卡左右滑着选，都是 1080×1350 的竖图：「省钱」晒省下的钱和回本倍数（订阅费和 API 价画在同一条上，卡上写清 API 价的口径和缓存读取占比）；「饭量」晒近 30 天吃掉的 token 和每日柱状图；「名片」晒宠物的等级和成就。可以换 12 种表情，不想露金额就打开“藏起金额”只晒倍数；存相册和分享各一个按钮。
- **额度节奏**：额度环上的白色刻度是"均匀用完"应该到的位置，环跑过刻度就是用快了。照现在的速度撑不到重置时，倒计时会换成红字"约 15:20 用完"；快重置还剩一大截，会提示"快重置了，还剩 X% 没用"。
- **提醒**（手机本地定时通知，不经过服务器）：额度重置时提醒，快重置还剩很多时提醒，照这个速度撑不到重置时提醒。三项都能在设置里单独关掉。
- **小组件**：主屏、锁屏、待机显示（StandBy）都能放，显示最紧张的额度、几点用完、省了多少和等级。夜间待机显示会自动变成单色。
- **灵动岛和锁屏实时卡片**：应用开着时会更新，离开应用后在灵动岛里看得到一对小眼睛和剩余百分比；过 20 分钟没更新，卡片会提示数据可能过时。
- **放上充电座自动打开**：苹果不允许应用自己在充电时启动。设置里有快捷指令的配置步骤，TokenPet 也提供「打开挂机屏」这个快捷指令操作。
- **成长和图鉴**：宠物累计吃掉的 token 决定等级（LV.1～LV.10）。13 个成就可以解锁 4 套新主题（全息紫、代码雨、熔岩红、土豪金）和 4 个饰品（天线、耳机、光环、皇冠）。原来的四种造型和五套主题一直能用，不会收回。
