package com.tokenpet.data

import com.tokenpet.core.AppLanguage

/** 和 iOS 共用同一段登录页修复剧本。 */
internal object ChatDemo {
    val chatKey = "claude:demo-chat"

    val reply: String
        get() = demoText(
            "这是演示。连上电脑后，这里是 Claude Code 或 Codex 的真实回复。",
            "This is a demo. Once a computer is connected, real replies from Claude Code or Codex show up here.",
        )

    val liveAsk: String
        get() = demoText("好，补一条点击登录的测试，然后把全部测试跑一遍。", "OK, add a test for tapping login, then run all the tests.")

    val livePlan: String
        get() = demoText(
            "好的。我在 `LoginForm.test.tsx` 里加一条：连点两次「登录」只发**一次**请求。加完跑一遍全部测试。",
            "Sure. I'll add a test to `LoginForm.test.tsx`: tapping “Log in” twice quickly sends only **one** request. Then I'll run the full test suite.",
        )

    val readFile: String get() = localizeCode(readFileSource)

    private val readFileSource = """
    import { useState } from "react";
    import { login } from "../api/auth";

    export function LoginForm() {
      const [email, setEmail] = useState("");
      const [password, setPassword] = useState("");

      async function onSubmit(e: React.FormEvent) {
        e.preventDefault();
        await login(email, password);
      }

      return (
        <>
          <form onSubmit={onSubmit}>
            <input value={email} onChange={(e) => setEmail(e.target.value)} />
            <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} />
          </form>
          <button type="submit">登录</button>
        </>
      );
    }
    """.trimIndent()
    val searchResult = """
    src/components/LoginForm.tsx:8:  async function onSubmit(e: React.FormEvent) {
    src/components/LoginForm.tsx:15:      <form onSubmit={onSubmit}>
    src/components/SignupForm.tsx:12:      <form onSubmit={handleSignup}>
    """.trimIndent()
    val fixDiff: String get() = localizeCode(fixDiffSource)

    private val fixDiffSource = """
    --- a/src/components/LoginForm.tsx
    +++ b/src/components/LoginForm.tsx
    @@ -4,22 +4,25 @@ import { login } from "../api/auth";
     export function LoginForm() {
       const [email, setEmail] = useState("");
       const [password, setPassword] = useState("");
    +  const [busy, setBusy] = useState(false);
     
       async function onSubmit(e: React.FormEvent) {
         e.preventDefault();
    -    await login(email, password);
    +    if (busy) return;
    +    setBusy(true);
    +    try { await login(email, password); } finally { setBusy(false); }
       }
     
       return (
    -    <>
    -      <form onSubmit={onSubmit}>
    -        <input value={email} onChange={(e) => setEmail(e.target.value)} />
    -        <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} />
    -      </form>
    -      <button type="submit">登录</button>
    -    </>
    +    <form onSubmit={onSubmit}>
    +      <input value={email} onChange={(e) => setEmail(e.target.value)} />
    +      <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} />
    +      <button type="submit" disabled={busy}>登录</button>
    +    </form>
       );
     }
    """.trimIndent()
    val firstRun = """
    > my-app@1.4.0 test
    > vitest run LoginForm

     ✓ src/components/LoginForm.test.tsx (12 tests) 312ms

     Test Files  1 passed (1)
          Tests  12 passed (12)
       Duration  1.84s
    """.trimIndent()
    val firstSummary: String
        get() = if (AppLanguage.tag == "zh") {
            """
            改好了，测试 12 个全过。

            **原因**：按钮在 `<form>` 外面，点了不会提交。

            **改动**：
            - 按钮挪进表单
            - 提交时先把按钮禁用，免得连点发两次请求

            要不要再补一条点击登录的测试？
            """.trimIndent()
        } else {
            """
            Fixed, all 12 tests pass.

            **Cause**: the button was outside the `<form>`, so clicking it didn't submit.

            **Changes**:
            - Moved the button into the form
            - Disabled the button while submitting, so double clicks don't send two requests

            Want me to add a test for clicking login?
            """.trimIndent()
        }
    val liveDiff: String get() = localizeCode(liveDiffSource)

    private val liveDiffSource = """
    --- a/src/components/LoginForm.test.tsx
    +++ b/src/components/LoginForm.test.tsx
    @@ -38,3 +38,16 @@ describe("LoginForm", () => {
         expect(screen.getByRole("button")).toBeEnabled();
       });
    +
    +  it("连点两次只发一次请求", async () => {
    +    const spy = vi.spyOn(auth, "login").mockResolvedValue({ ok: true });
    +    render(<LoginForm />);
    +    await user.type(screen.getByRole("textbox"), "me@example.com");
    +    const button = screen.getByRole("button", { name: "登录" });
    +    await user.click(button);
    +    await user.click(button);
    +    expect(spy).toHaveBeenCalledTimes(1);
    +  });
     });
    """.trimIndent()
    val liveSummary: String
        get() = if (AppLanguage.tag == "zh") {
            """
            ### 跑完了，51 个测试全过

            新加的测试在 `LoginForm.test.tsx` 第 41 行：

            1. 填好邮箱，连点两次「登录」
            2. 断言 `login` 只被调用了 **1** 次

            想自己再跑一遍的话：

            ```bash
            npm test -- LoginForm
            ```
            """.trimIndent()
        } else {
            """
            ### Done, all 51 tests passed

            The new test is at line 41 of `LoginForm.test.tsx`:

            1. Fill in the email and tap “Log in” twice quickly
            2. Assert `login` was called only **1** time

            To run it yourself:

            ```bash
            npm test -- LoginForm
            ```
            """.trimIndent()
        }

    /** 示例里的按钮文案和测试描述跟随应用语言。 */
    private fun localizeCode(code: String): String =
        if (AppLanguage.tag == "zh") code else code
            .replace("连点两次只发一次请求", "Two quick clicks send only one request")
            .replace("登录", "Log in")

    val liveOutput = listOf(
        "> my-app@1.4.0 test",
        "> vitest run",
        "",
        " ✓ src/utils/format.test.ts (9 tests) 41ms",
        " ✓ src/api/auth.test.ts (6 tests) 88ms",
        " ✓ src/components/Header.test.tsx (4 tests) 120ms",
        " ✓ src/components/SignupForm.test.tsx (8 tests) 264ms",
        " ✓ src/components/LoginForm.test.tsx (13 tests) 331ms",
        " ✓ src/pages/Dashboard.test.tsx (11 tests) 402ms",
        "",
        " Test Files  6 passed (6)",
        "      Tests  51 passed (51)",
        "   Start at  10:24:08",
        "   Duration  3.12s (transform 410ms, setup 0ms, collect 1.9s, tests 1.2s)",
    )
}
