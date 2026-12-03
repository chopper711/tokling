# iOS 1.1 提交审核

1.1（构建版本 6）的新东西：出门在外经中转连回电脑（默认打开）、新支持 Grok 和 Cursor、接着聊电脑上的对话时带出之前的内容、设置页滚动卡顿修复。1.0 的审核说明写的是“只走局域网、我们不运营服务器、不收集数据”，这一版有了中转服务器，审核说明、隐私政策都要跟着改，不然和实际不符。

## 提交前

1. 官网先发：隐私政策已加上中转一节（`website/privacy.html`），和小助手一起推到官网（2026-12-03 已随 1.1.0 发布）。审核员会点隐私政策链接，**要在提交审核前上线**。
2. 小助手 1.1.0 先发（2026-12-03 已发）：手机读中转地址靠电脑上的小助手，老版小助手在手机上只会提示升级。
3. App 隐私（App Privacy）**不用改**，仍然是“不收集数据”：中转只实时转发，不保存内容，日志里没有 IP，符合苹果“实时处理、不保留不算收集”的定义。

## App Store Connect 里要做的

1. 「App Store」页左上角加号新建版本 1.1，构建选 6。
2. 「此版本的新增内容」贴下面的文字。
3. 「App 审核信息」里的 Notes：把上次追加的那段里 `External services` 一行换成下面的版本，再在末尾补上中转说明。
4. 提交审核。

### 此版本的新增内容

中文（简体）：

```
· 出门在外也能连电脑：离开家里的 Wi-Fi 后，手机用流量照样能看额度、批准操作、和 AI 对话。遥控内容全程端到端加密。不想用可以在电脑上的小助手里关掉。
· 新支持 Grok 和 Cursor：看额度和用量，也能在手机上和它们对话、批准操作。
· 在手机上接着聊电脑上的对话，之前聊过的内容自动带出来，往上还能一直翻。
· 设置页滚动更流畅。
· 以上新功能请把电脑上的小助手更新到 1.1。
```

English:

```
· Connect away from home: after you leave your home Wi-Fi, your phone can still show quota, approve requests and chat with AI over mobile data. Remote-control traffic stays end-to-end encrypted. You can turn this off in the Tokling Helper on your computer.
· Grok and Cursor support: see their quota and usage, chat with them and approve their actions from your phone.
· Pick up a computer conversation on your phone and the earlier messages come with it. Keep scrolling up for more.
· Smoother scrolling in Settings.
· Update the Tokling Helper on your computer to 1.1 for these features.
```

### Notes：替换 External services 那一行

```
- External services: Tokling Helper (our free open-source companion app on the user's computer); our optional relay server (see below); GitHub Pages (website and helper updates); DeepSeek/Kimi official balance APIs only if the user enters their own API key. No data collection, no AI service used by the app itself.
```

### Notes：末尾追加

```

New in 1.1 – optional relay:
- What it is: a small relay server we operate so the phone can reach the user's own computer when they are not on the same Wi-Fi. It is on by default in Tokling Helper 1.1 and can be turned off at any time in the Helper's panel on the computer ("Reach this computer away from home").
- Pairing never goes through the relay; the phone must first pair on the same local network. Every relayed request still requires the device token issued during pairing.
- Remote-control traffic (approvals and chats) is end-to-end encrypted (X25519 + AES-GCM) between phone and computer; the relay cannot read or modify it. Both legs use HTTPS.
- The relay only forwards requests in real time. It stores no request content and no IP addresses; it keeps only a random computer ID and a hash of that computer's key.
- How to test without a computer: Demo mode is unchanged. In Settings > Remote Control the new "Away from home" section explains the feature; with a paired computer that has the relay turned on, the connection status shows "via relay" when the phone is off the home network.
- Privacy policy updated: https://chopper711.github.io/tokling/privacy.html
```

## 万一被问

- **为什么要服务器**：电脑在家里的路由器后面，手机在外面没法直接连，需要一台公网服务器中间传话。
- **会不会收集用户数据**：不存内容、不记 IP，遥控内容端到端加密；代码开源（MIT），中转在仓库的 `relay/` 目录。
- **要不要账号或付费**：不要，这一版中转免费，没有账号。
