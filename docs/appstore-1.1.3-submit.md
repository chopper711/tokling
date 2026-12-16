# iOS 1.1.3 提交说明（构建版本 7）

AI 变装（内购）这一版不上：`storeEnabled = false`，设置入口、预览条、演示里的变装都隐藏。内购等付费协议、税务、银行信息和商品配好后随 1.2 提交，草稿见 `appstore-1.2-submit.md`。

## 新增内容（What's New）

**简体中文**

- 手机遥控加“全部放行”模式：AI 干活不再每一步都来问你，对话中途也能随时切换。
- 对话页显示这次实际在用的模型；和电脑上用的不一样时会提醒你，并给出一键改回的办法。
- 接着聊电脑上的对话，会自动带出之前聊过的内容，可以往前翻更早的。
- 额度页首尾循环翻页；额度环按数量重新排版，Gemini 的四个额度一排放下，只有一个额度时居中。
- 竖屏时显示状态栏，下拉一次就能拉出通知中心；横屏挂机仍然全屏。
- 眼睛选择改成横着滑的卡片；单眼核心退役，已自动换成面罩双眼。

**English**

- Remote control adds an "Allow everything" mode, so the AI stops asking at every step. You can switch modes mid-conversation.
- The chat screen shows the model actually in use. If it differs from the one on your computer, you get a heads-up and a one-tap fix.
- Picking up a computer conversation brings the earlier messages along, and you can load older ones.
- The quota pages now loop from last to first. Quota rings are laid out by count: Gemini's four fit in one row, and a single ring is centered.
- In portrait, the status bar is back and one swipe opens Notification Center. Landscape standby stays full screen.
- The eye style picker is now a swipeable carousel. The single-eye Core style has been retired and switches to Visor automatically.

## 审核说明（App Review Notes）

沿用 1.1 的说明（`appstore-1.1-submit.md`），不用改：这一版没有内购，中转行为和隐私政策没变。

“全部放行”只作用于用户自己电脑上的 AI 编程工具，打开时手机会先弹确认；如果审核问起，可以补一句：

"Allow everything" only applies to the AI coding tool running on the user's own computer, which the user already controls. The phone asks for confirmation before turning it on, and the user can switch back at any time.
