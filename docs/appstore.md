# App Store 填写内容（首发）

照着复制到 App Store Connect。主要语言英语，另加「简体中文」本地化。括号里是字数上限。

## 基本信息

| 项 | 填 |
|---|---|
| 名称（30） | TokenPet |
| 套装 ID | com.tokenpet.ios |
| SKU | tokenpet-ios |
| 主要类别 | 开发者工具 Developer Tools |
| 次要类别 | 效率 Productivity |
| 价格 | 免费 |
| 销售地区 | 全部，**去掉中国大陆** |
| 隐私政策网址 | https://chopper711.github.io/tokenpet/privacy.html |
| 技术支持网址 | https://chopper711.github.io/tokenpet/support.html |
| 营销网址 | https://chopper711.github.io/tokenpet/ |
| 版权 | 2026 TokenPet |

## English (primary)

**Subtitle (30)**
```
AI quota desk pet & remote
```

**Promotional Text (170)**
```
Turn a spare phone into a desk pet that watches your Claude Code, Codex and Antigravity quota — and approve or chat with the AI on your computer from your phone.
```

**Description (4000)**
```
TokenPet turns a spare iPhone into a desk pet for your AI coding subscriptions.

Put it on your desk, plug it in, and it stays on: a pair of glowing eyes on one side, your AI quota on the other. The pet reacts to what the AI on your computer is doing — thinking, waiting for you, done.

SEE YOUR QUOTA AT A GLANCE
• Claude Code, Codex, Antigravity, DeepSeek and Kimi in one place
• How much of each 5-hour and weekly limit is left, and when it resets
• Usage by day and by project

SEE WHAT YOUR SUBSCRIPTIONS SAVED YOU
• Your token usage priced at public API rates, compared with what you pay
• A payoff multiplier, from “Warming up” to “Legendary”
• Share cards to show off your savings

KNOW WHEN THE AI NEEDS YOU
• Alerts on your phone and Apple Watch when a session finishes or is waiting for approval
• Live Activity and widgets

CONTROL THE AI ON YOUR COMPUTER FROM YOUR PHONE
• Approve or deny commands and file edits from Claude Code and Codex
• Start a new chat with Claude Code, Codex or Antigravity on any project folder, pick the model and effort
• Continue a chat you started on the computer

PRIVATE BY DESIGN
• No account, no cloud. Your phone talks to the free TokenPet Helper on your computer over your local network, end-to-end encrypted.
• Nothing is collected.

HOW IT WORKS
1. Install the free TokenPet Helper on your Mac or Windows PC: chopper711.github.io/tokenpet
2. Make sure Claude Code, Codex or Antigravity is installed and signed in on that computer.
3. Open TokenPet on the same Wi-Fi and tap your computer.

Completely free: no ads, no account, no in-app purchases. Eyes, themes and accessories unlock as you earn achievements.

TokenPet is an independent app and is not affiliated with Anthropic, OpenAI or Google.
```

**Keywords (100 bytes)**
```
claude,codex,antigravity,ai,quota,usage,token,coding,agent,desk,pet,standby,approve,developer,limit
```

**What's New**
```
First release.
```

## 简体中文

**副标题（30）**
```
AI 额度桌宠，手机遥控电脑 AI
```

**宣传文本（170）**
```
把闲置手机变成桌宠：看 Claude Code、Codex、Antigravity 的额度还剩多少，订阅帮你省了多少钱；电脑上的 AI 要批准、想发起对话，手机上就能搞定。
```

**描述**
```
TokenPet 把闲置的 iPhone 变成 AI 编程订阅的桌宠。

放在桌上插着电，它一直亮着：一边是一双会发光的眼睛，一边是你的 AI 额度。电脑上的 AI 在思考、在等你、干完了，宠物都会有反应。

额度一眼看清
• Claude Code、Codex、Antigravity、DeepSeek、Kimi 放在一起看
• 5 小时额度和每周额度各剩多少、什么时候重置
• 按天、按项目看用量

订阅帮你省了多少
• 按公开的 API 价格折算你的用量，和你付的订阅费对比
• 回本倍数，从「热身中」到「传说级」
• 一键生成分享图

AI 要你的时候马上知道
• 会话干完、等你批准时，手机和 Apple Watch 都会提醒
• 实时活动和桌面小组件

在手机上遥控电脑里的 AI
• Claude Code、Codex 要运行命令、改文件时，在手机上批准或拒绝
• 选一个项目，让 Claude Code、Codex 或 Antigravity 开始新对话，选模型和强度
• 接着聊电脑上开过的对话

隐私
• 不用注册，不上云。手机和电脑上免费的 TokenPet 小助手在局域网里直接通信，端到端加密。
• 不收集任何数据。

怎么用
1. 在 Mac 或 Windows 电脑上装免费的 TokenPet 小助手：chopper711.github.io/tokenpet
2. 确认电脑上装好并登录了 Claude Code、Codex 或 Antigravity。
3. 手机连同一个 Wi-Fi，打开 TokenPet，点一下你的电脑。

完全免费：没有广告，不用注册，没有内购。眼睛、主题、饰品靠成就逐步解锁。

TokenPet 是独立应用，与 Anthropic、OpenAI、Google 没有关联。
```

**关键词（100 字节，中文每字 3 字节）**
```
claude,codex,antigravity,AI额度,用量,桌宠,编程,开发者,批准
```

**新内容**
```
首个版本。
```

## 内购商品（首发不上，第二版再加）

首发版把付费入口藏了（`ios/Shared/Entitlements.swift` 的 `storeEnabled = false`），App Store Connect 里先不建内购，也不用等付费协议、税务和银行信息。第二版建好下面这个商品、把开关改成 true，审核备注里写回“Settings → Unlock All Looks”那一句。

| 项 | 填 |
|---|---|
| 类型 | 非消耗型项目 Non-Consumable |
| 参考名称 | Unlock All Looks |
| 产品 ID | com.tokenpet.app.skins |
| 价格 | $4.99（价格等级按 4.99 美元） |
| 显示名称（en，30） | Unlock All Looks |
| 描述（en，45） | Every eye style, theme and accessory, now |
| 显示名称（zh） | 外观全解锁 |
| 描述（zh） | 眼睛、主题和饰品不用做成就，直接全开 |
| 审核截图 | 付费页截图（desktop/dist/appstore/ 里的 settings 或另拍付费页） |
| 审核备注 | Unlocks cosmetic looks only. All features are free. Open Settings → Unlock All Looks. |

## App 隐私（问卷）

- 「你或你的第三方合作伙伴是否从此 App 收集数据？」→ **否，我们不从此 App 收集数据**。
  （数据只在用户自己的手机和电脑之间走局域网；内购由 Apple 处理。）

## 年龄分级

所有问题选「无」；「无限制的网页访问」否；「用户生成内容」否。结果 4+。
（对话内容来自用户自己电脑上的 AI 工具，不在 App 内公开分享。如被问到，可在审核备注里说明。）

## 出口合规

- 「App 是否使用加密？」→ 是（遥控通道用标准的端到端加密，系统和标准库提供的算法）。
- 「是否符合豁免条件」→ 选适用豁免：仅使用操作系统提供的或标准的加密，用于保护用户数据传输（Category 5 Part 2 豁免，大众市场）。
- 也可以在 Info.plist 里写 `ITSAppUsesNonExemptEncryption = NO`，之后每次上传就不用再答。

## 审核备注（App Review Information）

```
TokenPet works with the free TokenPet Helper app on the user's Mac or Windows computer (download: https://chopper711.github.io/tokenpet/). It reads AI coding tool usage on that computer and talks to the phone over the local network.

Reviewers don't need a computer: when the app is not paired, it runs in Demo mode with sample data, so every screen can be explored —
• Home: the desk pet and quota dashboard (rotate to landscape for the standby layout).
• Tap "Chat" at the bottom to see the remote chat UI; a demo chat plays automatically and shows an approval card after about 20 seconds.

No account or login is required. The Local Network permission is used only to find the user's own computer.
```
联系信息填账号持有人的姓名、电话、邮箱（只给审核员看）。不需要演示账号。
