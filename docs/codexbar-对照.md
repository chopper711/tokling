# CodexBar 功能对照（2026-11-25）

对照对象：[steipete/CodexBar](https://github.com/steipete/CodexBar)，2.3 万星，MIT 协议，最近一次提交是 2026-11-21。依据是它的 README 和 docs/ 下的 ui、configuration、widgets、sessions、credential-notifications、claude-multi-account、cost-reporting-periods、predictive-refresh-policy、dashboard-api 几篇文档。

CodexBar 是 Mac 菜单栏工具，核心是“所有 AI 编程服务的额度放在菜单栏”。TokenPet 是手机横放常亮的桌宠加额度面板，形态不同。所以这份对照只看“额度和花费”这部分怎么借鉴，菜单栏本身的东西不搬。

## 一、我们已经有的

| CodexBar 功能 | TokenPet 现状 |
|---|---|
| 各家 5 小时 / 每周 / 每月额度和重置倒计时 | 有。目前接了 Codex、Claude Code、Antigravity、Kimi Code，余额类有 DeepSeek、Kimi 开放平台 |
| Settings → Providers 开关和拖动排序 | 刚加了“服务显示和顺序”。区别：CodexBar 关掉就不取数，我们只是手机不显示 |
| 节奏（超前/有余量）和“预计几点用完” | 有，额度环上有节奏刻度，还会写“约 15:20 用完” |
| 重置提醒、没用完的额度快重置时提醒、周重置撒彩屑 | 都有 |
| Codex、Claude 本地日志扫描算花费 | 有，还按 API 价折算出“订阅帮你省了多少” |
| 额度消耗曲线（burndown） | 有，点额度环打开 |
| 花费按项目、时间、模型分析 | 有 |
| 官方状态页轮询、故障标记 | 有（Claude/OpenAI/Gemini/Kimi/DeepSeek） |
| Agent Sessions（电脑上的 AI 会话） | 有，而且更进一步：等批准、完成、出错时手机和手表会提醒 |
| 自适应刷新（AI 在干活时刷新得勤） | 有，干活时 2 分钟一次 |
| WidgetKit 小组件 | 有，另外还有灵动岛、锁屏实时活动、手表表盘 |
| 分享用量截图 | 有省钱分享卡 |

我们独有、CodexBar 没有的：宠物和表情、手表、灵动岛、手机常亮备屏、成长等级和图鉴。

## 二、值得集成的（按优先级）

1. **关掉服务时电脑也不取数。** 小助手配置里本来就有 `enabled`，只差把手机上的开关同步过去。不用的服务不再去请求，也就少一次被 Claude 接口限流（429）的机会。改动小。
2. **中英文双语。** 首发打算上海外地区，英文是硬门槛。CodexBar 做了 23 种语言，我们先做中英两种就够了。
3. **额度阈值提醒。** 比如用到 80%、95% 和用光时各提醒一次，阈值可以自己调。现在我们只有“预计用完前 30 分钟”这一种。
4. **登录过期 / Key 失效提醒。** Claude 登录过期、API Key 被吊销时主动说一声。现在只在卡片上显示“读取出错”，不会推送提醒。
5. **再多接几家服务。** CodexBar 接了 115 家，我们挑观众最常用、能靠本地文件、OAuth 或 API Key 读到的：
   - Cursor、GitHub Copilot、Gemini CLI
   - z.ai（智谱 GLM Coding Plan）、MiniMax、豆包（火山方舟）、阿里 Coding Plan、硅基流动
   - OpenRouter

   它是 MIT 协议，每家的接口和读法可以直接参考它的 docs/<服务>.md。只能靠读浏览器 cookie 的服务往后放。
6. **小组件可以指定看哪一家。** 现在小组件固定显示“最紧张的那家”。CodexBar 的小组件可以钉住某一家服务，加一个小组件配置项就行。
7. **录屏模式（隐藏个人信息）。** 一键把项目名、账号、电脑名换成占位文字。CodexBar 有“Hide personal info”。我们拍频道素材时正好用得上。
8. **显示偏好。** 显示“剩余%”还是“已用%”；重置时间写成“还剩 2 小时”还是“15:20”。都是小开关。
9. **多账号。** 比如同时开两个 Claude 订阅、多个 Codex workspace，分开看额度。用的人不多，但都是重度用户，适合放进 Pro。
10. **余额类服务的本月花费和花费上限。** 比如 OpenAI Admin API、OpenRouter，显示“本月花了多少 / 上限多少”。中等工作量。

## 三、不要的

| CodexBar 功能 | 不要的原因 |
|---|---|
| 菜单栏图标、合并图标、图标排版编辑器（token 拼版式） | Mac 菜单栏专属，我们是手机备屏 |
| 一口气接 115 家 | 维护成本太高；按观众挑十来家就够 |
| 读浏览器 cookie、钥匙串、全盘访问 | 隐私风险大、上架审核麻烦，只用本地文件、OAuth、API Key |
| claude-swap 账号切换器适配 | 小众工具 |
| Sparkle / Homebrew 自动更新 | 手机走 App Store；小助手以后再考虑自动更新 |
| Linux 桌面版和各种桌面插件 | 不是我们的方向（小助手 Mac/Windows 通用已经够了） |
| 外部事件钩子（触发时跑脚本） | 只有极客会用，先不做 |
| `codexbar serve` 给别的设备读 | 小助手已经有 HTTP 接口，有人要时写个文档就行 |
| 自定义终端、全局快捷键、23 种语言、14 种货币 | 先中英双语、美元加人民币 |
| 企业 Admin API 花费仪表盘 | 个人用户用不上 |
