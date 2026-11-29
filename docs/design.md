# TokenPet 第一版设计

## 做什么、为什么

iPhone 横放充电时全屏常亮，左边一只科技感的"神经核心"宠物（主体是一双会动的眼睛），右边是 AI 订阅用量面板：剩余额度、重置倒计时、token 数，再按 API 标价折算成钱，告诉用户"这个月订阅比按量付费省了多少"。

先自己用，同时当频道素材拍视频，看反响再决定上架、安卓、Windows。

## 范围

做：
- Mac 小助手（`helper/`）：读本机数据，局域网广播，配对后给手机提供 JSON。
- iOS 应用（`ios/`）：横屏常亮、宠物、触摸和震动交互、用量面板、主题、自动发现 Mac、演示模式。

不做（以后再说）：回复消息（iOS 不允许）、待机模式小组件、安卓、Windows 安装包（代码已按跨平台写）、菜单栏图标界面。

## 数据来源

| 服务 | 额度 | token / 费用 | 用户要做的 |
|---|---|---|---|
| Codex | `codex app-server` JSON-RPC `account/rateLimits/read` | `~/.codex/sessions`、`archived_sessions` 里的 `token_count` 事件 | 无 |
| Claude Code | 钥匙串 `Claude Code-credentials` 的 OAuth 令牌 → `api.anthropic.com/api/oauth/usage` | `~/.claude/projects/**/*.jsonl` 里的 `message.usage`，按 message.id + requestId 去重 | 第一次读钥匙串时 macOS 会弹窗，点"始终允许" |
| Antigravity | Antigravity 自带命令行：`agy -p /usage --output-format json`（内置斜杠命令，不耗 token） | 暂无 | 装了 Antigravity 命令行 |
| DeepSeek | `GET api.deepseek.com/user/balance` 余额 | 暂无 | 在配置里填 API Key |
| Kimi 开放平台 | `GET api.moonshot.cn/v1/users/me/balance` 余额 | 暂无 | 填 API Key |
| Kimi Code 会员 | `GET api.kimi.com/coding/v1/usages`（非官方文档） | 暂无 | 填 Kimi Code Key |

价格表来自 `models.dev/api.json`，缓存 24 小时。费用是"按 API 标价估算"，界面上要写明。

"省了多少" = 最近 30 天按 API 标价估算的费用 − 订阅月费。月费按套餐自动识别（Codex Plus 20、Pro 200；Claude Pro 20、Max 5x 100、Max 20x 200），识别不了的在配置里填。

日志很大（实测 Claude 8.6G），只扫最近 35 天修改过的文件，按文件的大小和修改时间缓存解析结果，追加的内容只读新增部分。

## 手机和电脑怎么连

- 小助手监听 `0.0.0.0:47615`，用 Bonjour 广播 `_tokenpet._tcp`，TXT 里带 `id`、`name`、`v=1`。
- 配对：小助手启动时在终端打印 6 位配对码（`tokenpet pair` 可重新生成，10 分钟有效）。手机找到电脑后输入配对码，`POST /v1/pair` 换到长期令牌，存进钥匙串。
- 之后带 `Authorization: Bearer <令牌>`：
  - `GET /v1/snapshot` 取最新快照（小助手每 2 分钟后台刷新一次）
  - `POST /v1/refresh` 立即刷新再返回
- 局域网明文 HTTP，令牌防止同网段其他人读取。iOS 用 `NSAllowsLocalNetworking`。

快照格式见 `helper/src/types.ts`，iOS 端 `Models.swift` 与之一一对应。

## 宠物

一颗悬浮的发光核心，主体是一双眼睛。四种造型：面罩双眼、单眼核心、像素 LED、光环眼；五套主题色：霓虹青、赛博品红、琥珀终端、极光绿、白色极简。

情绪由用量和交互决定：平时、开心、得意（省钱多）、着急（额度超过 85%）、困（夜里或很久没碰）、睡着、头晕、生气、被摸舒服、思考中（刷新数据时）。

交互和震动（Core Haptics）：
- 单击：眨眼弹一下，轻震
- 双击：开心眯眼，成功震动
- 长按：被摸，眼睛眯起，持续的"呼噜"震动
- 拖动：眼睛跟着手指，有细小的刻度震动
- 连点 5 下以上：生气，两下重震
- 摇手机：头晕转圈眼，持续乱震
- 倾斜手机：眼睛往低处看
- 刷新数据：扫描动画；省的钱变多时有"叮叮叮"的升调震动
- 面板：切换服务商有卡位震动，点额度环会重新跑一遍并伴随刻度震动

常亮相关：`isIdleTimerDisabled`，隐藏状态栏和主屏指示条；宠物和面板每几分钟整体漂移几个像素防烧屏；22 点到 7 点自动调暗、宠物犯困；10 分钟没碰睡着。

## 我做的决定（可以改）

- 小助手用 Bun + TypeScript，`bun build --compile` 打成单文件，以后同一套代码出 Windows 版。
- iOS 最低 17，纯 SwiftUI + Core Haptics + CoreMotion + Network 框架，不引第三方库。
- 没连电脑时进入演示模式，用假数据跑满所有动画，方便拍视频和审核。
- 项目名暂叫 TokenPet。
