# iOS 1.2 提交说明（草稿）

## 新增内容（What's New）

**中文**

- AI 变装：电脑上哪个 AI 在干活，宠物就换成它的样子。Claude 戴上细框眼镜，Codex 眼里闪着光标，Grok 半眯着眼坏笑……两家同时干活时左右眼各变一家。一次买断，6 种眼睛都能变。
- 眼睛选择改成横着滑的卡片，选中有勾选动画，还能直接预览各家变装。
- 单眼核心退役，已自动换成面罩双眼。

**English**

- AI Cosplay: your pet dresses up as whichever AI is working on your computer — Claude in thin round glasses, a blinking cursor for Codex, a smirking half-squint for Grok… Two AIs at once? Each eye takes one. One-time purchase, works with all 6 eye styles.
- The eye style picker is now a swipeable carousel with a check animation and a live cosplay preview.
- The single-eye Core style has been retired; it switches to Visor automatically.

## 内购商品

- 产品 ID：`com.tokling.ios.cosplay`，非消耗型，$2.99
- 名称：AI 变装 / AI Cosplay
- 描述：电脑上哪个 AI 在干活，宠物就变成它的样子 / Your pet dresses up as whichever AI is working on your computer
- 审核截图：设置页的变装预览条，或没配对时的演示剧本（演示模式免费演示变装）
- 旧商品 `com.tokling.ios.skins` 不提交（如已创建，从销售中移除）

## 审核说明（App Review Notes）要补的一段

The only in-app purchase is "AI Cosplay", a non-consumable cosmetic. It changes how the pet's eyes look while an AI coding tool is working. All functionality stays free. To see it without pairing a computer: open the app unpaired — the demo session plays automatically and shows the cosplay. Settings → Pet → "Preview AI Cosplay" also previews each look. The costumes are original drawings that only borrow each tool's brand colour; they contain no logos or likenesses of real people.

## 发版前要在 App Store Connect 做的

1. 签付费 App 协议，填税务和银行信息
2. 新建内购商品（上面的 ID、价格、名称、描述、审核截图）
3. 把内购加到 1.2 版本里一起提交
