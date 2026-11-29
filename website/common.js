// 所有页面共用：选语言、填 data-i18n 文案、GitHub 链接、页脚年份和版本号。
// 首页（app.js）和帮助、隐私页都靠它；页面把要随语言刷新的函数放进 TPPage.onLang，最后调 TPPage.start()。
(function () {
  const CFG = window.TOKENPET_CONFIG || {}, I18N = window.TOKENPET_I18N, LANGS = window.TOKENPET_LANGS;
  const GH = CFG.github || "https://github.com/chopper711/tokenpet";
  const $$ = (s) => [...document.querySelectorAll(s)];
  const P = { lang: "en", onLang: [] };

  P.t = (k) => ((I18N[P.lang] && I18N[P.lang][k]) || I18N.en[k] || k).replace(/\{gh\}/g, GH);

  // 把 zh-Hant、zh-HK、ja-JP 这类写法归到页面支持的语言上，认不出来返回 null
  function norm(raw) {
    const l = String(raw || "").toLowerCase();
    if (!l) return null;
    if (l.startsWith("zh")) return /tw|hk|mo|hant/.test(l) ? "zh-TW" : "zh-CN";
    const hit = LANGS.find(([code]) => code.toLowerCase() === l || code === l.slice(0, 2));
    return hit ? hit[0] : null;
  }
  // 优先级：网址里的 ?lang= → 上次手动选的 → 浏览器语言 → 英文
  function pick() {
    const q = norm(new URLSearchParams(location.search).get("lang"));
    if (q) return q;
    let saved = null; try { saved = localStorage.getItem("tokenpet.lang"); } catch (e) {}
    if (saved && I18N[saved]) return saved;
    for (const raw of navigator.languages || [navigator.language || "en"]) { const l = norm(raw); if (l) return l; }
    return "en";
  }

  P.set = (l) => {
    P.lang = l; document.documentElement.lang = l;
    $$("[data-i18n]").forEach((el) => (el.innerHTML = P.t(el.dataset.i18n)));
    const titleKey = document.body.dataset.title || "meta.title";
    document.title = P.t(titleKey);
    const desc = document.querySelector('meta[name="description"]');
    if (desc && !document.body.dataset.title) desc.content = P.t("meta.desc");
    P.onLang.forEach((f) => f());
  };

  P.start = () => {
    const sel = document.getElementById("lang");
    if (sel) {
      LANGS.forEach(([code, name]) => sel.add(new Option(name, code)));
      sel.addEventListener("change", () => { try { localStorage.setItem("tokenpet.lang", sel.value); } catch (e) {} P.set(sel.value); });
    }
    $$("[data-gh]").forEach((a) => { a.href = GH + a.dataset.gh; a.rel = "noopener"; });
    $$(".ver").forEach((e) => (e.textContent = CFG.version || "0.2.0"));
    const y = document.getElementById("year"); if (y) y.textContent = new Date().getFullYear();
    const l = pick(); if (sel) sel.value = l; P.set(l);
  };

  window.TPPage = P;
})();
