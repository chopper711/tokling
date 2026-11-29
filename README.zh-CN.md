# Tokling

[English](README.md) | 简体中文

**给 AI 编程订阅配一只桌宠。** 把闲置的手机横放在桌上常亮：左边是一对会发光的科技感眼睛，右边是 Claude Code / Codex / Antigravity 的额度面板，再按 API 价算出订阅帮你省了多少钱。电脑上的 AI 干完活或者等你批准时，手机和 Apple Watch 一起提醒；在手机上就能批准，也能直接和 Claude Code、Codex、Antigravity 开新对话。

- 官网和下载：https://chopper711.github.io/tokling/
- 安装包也在 [GitHub Releases](https://github.com/chopper711/tokling/releases)
- 协议：MIT。本项目是独立工具，和 Anthropic、OpenAI、Google、DeepSeek、Moonshot 都没有关系。

## 目录结构

| 目录 | 内容 |
|---|---|
| `helper/` | 电脑上的小助手（Bun + TypeScript，Mac / Windows 通用）：读本机 AI 工具用量和 DeepSeek / Kimi 余额，局域网广播，和手机端到端加密通信，替手机驱动 Claude Code / Codex / Antigravity 对话 |
| `ios/` | iPhone 应用、Apple Watch 应用、小组件（SwiftUI） |
| `android/` | 安卓版（Kotlin + Jetpack Compose），从 iOS 移植 |
| `desktop/` | Mac 菜单栏应用和打包脚本 |
| `website/` | 官网 |
| `docs/` | 设计文档（中文），入口是 `docs/design.md` |

开发约定和常用命令见 `CLAUDE.md`。

## 电脑端

普通用户装安装包就行，不用碰命令行：

| 系统 | 安装包 | 用法 |
|---|---|---|
| Mac | `Tokling-Helper-<版本>.dmg` | 拖进“应用程序”，打开后菜单栏出现小眼睛，点开就是控制面板；底部可开“开机自动运行” |
| Windows | `Tokling-Windows-<版本>.zip` | 解压后双击 `Tokling.exe`，右下角出现小眼睛托盘图标，第一次会自动弹出控制面板 |

控制面板由小助手在 `http://127.0.0.1:47615/ui` 提供，只能本机打开：已连接的手机、配对码、各家额度、正在跑的 AI 会话、刷新间隔、开机自启。

Windows 版没有数字签名，SmartScreen 会拦一下，点“更多信息 → 仍要运行”。

### 从源码运行

```bash
cd helper
bun install
bun run src/cli.ts serve        # 启动；手机点一下这台电脑，电脑上弹框点“允许”就连上
bun run src/cli.ts snapshot     # 打印一次完整数据，检查各家能不能读到
bun test                        # 测试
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
./dist/tokenpet price antigravity 20    # 手动设订阅月费（美元），用来算“省了多少”
./dist/tokenpet devices                 # 已配对的手机；devices clear 全部清掉
./dist/tokenpet doctor                  # 逐个核对各家数据是不是真拿到了
```

打电脑端安装包（产物在 `desktop/dist/`）：

```bash
desktop/build.sh            # Mac dmg + Windows zip
desktop/build.sh mac        # 只打 Mac
desktop/build.sh win        # 只打 Windows
```

注意：
- 第一次读 Claude 额度时，macOS 会问能不能访问钥匙串里的 “Claude Code-credentials”，点“始终允许”。
- Antigravity 调用它自带的命令行 `agy -p /usage --output-format json` 来读（不跑模型、不耗 token），要先在 Antigravity 里装好命令行工具。
- DeepSeek、Kimi 走官方余额接口，花费按余额下降累计。
- 小助手不依赖第三方工具。Codex、Claude 的取数方法参考了 CodexBar（MIT），代码是独立实现的。
- 配置和缓存都在 `~/.tokenpet/`。

## 手机端

### iPhone 和 Apple Watch

```bash
cd ios && xcodegen          # 改了 project.yml 后重新生成工程
```

1. 打开 `ios/TokenPet.xcodeproj`，在 TokenPet 目标的 Signing & Capabilities 里把 Team 换成你自己的。
2. iPhone 用数据线连电脑，在 iPhone 的「设置 → 隐私与安全性」里打开开发者模式。
3. Xcode 顶部选你的 iPhone，点运行。第一次要在「设置 → 通用 → VPN 与设备管理」里信任开发者。
4. 应用打开后先是演示数据；点设置 → 连接电脑 → 点你的电脑，电脑上弹框点“允许”。

手表应用跟着 iPhone 应用一起安装。用免费 Apple ID 签名的话，7 天后要重新装一次。

### 安卓

官网可以直接下载签名好的安装包。从源码编译要 JDK 17 或 21：

```bash
cd android
./gradlew :app:assembleDebug     # → app/build/outputs/apk/debug/
```

## 功能

- **额度面板**：各家额度环、重置倒计时、近 30 天用量。环上的白色刻度是“均匀用完”应该到的位置，照现在的速度撑不到重置时会提示几点用完。
- **省钱**：按公开 API 价折算用掉的 token，和订阅费对比，算出回本倍数。只是估算，不是账单。
- **会话提醒**：小助手追踪电脑上每个 AI 会话，干完了、卡住了、等批准时，手机、手表、灵动岛一起提醒。
- **遥控**：在手机上批准或拒绝工具调用，也能开新对话、接着聊已有会话。通道端到端加密，只走局域网。
- **宠物**：27 种表情、4 种造型、5 套主题，每种触摸都有对应的震动。放着不管它会自己找事做，再久点就睡着。
- **Apple Watch、小组件、灵动岛**：不用打开应用也能看额度。
- **分享卡**：晒省下的钱、近 30 天吃掉的 token、宠物等级和成就。
- **成长和图鉴**：吃掉的 token 决定等级，成就解锁新主题和饰品。
- **防烧屏**：画面每 3 分钟整体挪几个像素，23 点到 7 点自动调暗。

### 交互

| 动作 | 宠物 | 震动 |
|---|---|---|
| 单击 | 眨眼、弹一下 | 轻“啵” |
| 双击 | 开心眯眼，冒火花 | 两下上扬 |
| 连点 5 下 | 生气，歪头 | 两下重震 |
| 按住不动 | 被摸舒服，松手冒爱心 | 持续的呼噜 |
| 拖动 | 眼睛跟着手指 | 细小刻度 |
| 来回摸 | 爱心眼 | 心跳 |
| 摇手机 | 转圈眼、头晕 | 一阵乱抖 |
| 倾斜手机 | 往低处看 | — |
| 省的钱变多 | 得意、撒金币 | 叮叮叮升调 |
| 额度超过 85% | 着急冒汗 | 警告 |
| 10 分钟没碰 | 睡着冒 Z，碰一下吓醒 | 惊醒 |
| 电脑断开 | 眼睛变暗、左右找人、偶尔花屏 | — |

## 隐私

数据只在你自己的电脑和手机之间走局域网，不经过我们的服务器，不用注册账号。
