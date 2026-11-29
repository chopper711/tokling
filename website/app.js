// 首页逻辑：主题、首屏演示、账本和回本称号、会话演示、宠物实验台、外观解锁价格、下载按钮。语言切换在 common.js。
(function () {
  const TP = window.TP, CFG = window.TOKENPET_CONFIG || {}, PAGE = window.TPPage;
  const $ = (s, r = document) => r.querySelector(s), $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const fmt = (n, d = 0) => n.toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });
  const t = PAGE.t, onLang = PAGE.onLang;   // 语言切换在 common.js

  /* ---------- 主题 ---------- */
  // [主色, 主色 rgb, 渐变的第二个颜色, 特效]。后四套是 App 里靠成就解锁的特色配色
  const THEMES = {
    neon: ["#2ce8ff", "44,232,255"], magenta: ["#ff4fd8", "255,79,216"], amber: ["#ffb224", "255,178,36"], aurora: ["#3dff9a", "61,255,154"], mono: ["#eef3f8", "238,243,248"],
    holo: ["#b48cff", "180,140,255", "#5ef2ff", "holo"], matrix: ["#39ff6a", "57,255,106", "#b6ffc9", "rain"],
    lava: ["#ff4a2e", "255,74,46", "#ffc23d", "ember"], gold: ["#ffe27a", "255,214,90", "#ff9d1a", "shine"],
  };
  const SPECIAL = ["holo", "matrix", "lava", "gold"];
  // 新加的三种眼型，页面上带 NEW 标；config.js 里 conceptStyles 设为 false 就不显示
  const CONCEPT = ["cat", "crt", "mecha"];
  const STYLES = TP.STYLES.filter((x) => CFG.conceptStyles !== false || !CONCEPT.includes(x));
  let theme = "neon";
  function setTheme(k) {
    theme = k; TP.theme = { eye: THEMES[k][0], rgb: THEMES[k][1], eye2: THEMES[k][2], fx: THEMES[k][3] };
    document.documentElement.style.setProperty("--eye", THEMES[k][0]);
    document.documentElement.style.setProperty("--eye-rgb", THEMES[k][1]);
    drawMoodWall(); renderChips();
  }
  // 外观解锁卡片上的一排色块：每套主题一个
  // 应用里还没开卖：藏掉买断卡片，免费卡片单独一列
  if (!CFG.looksForSale) { $(".plan.looks").remove(); $(".plans").style.gridTemplateColumns = "minmax(0, 620px)"; }
  else $("#looksSwatches").innerHTML =Object.values(THEMES).map((v) => `<i style="background:${v[2] ? `linear-gradient(135deg,${v[0]},${v[2]})` : v[0]};color:${v[0]}"></i>`).join("");

  /* ---------- 首屏：手机里的挂机屏 ---------- */
  const hero = new TP.Pet($("#heroPet"), { style: "pixel", onMood: (m) => ($("#hudMood").textContent = m.toUpperCase()) });
  const C = 251.3;
  const setRing = (id, tick, num, v, pace) => {
    $(id).style.strokeDashoffset = C * (1 - v / 100); $(tick).style.transform = `rotate(${pace * 3.6}deg)`; $(num).textContent = v;
  };
  const CARDS = [
    { name: "Codex", plan: "Plus", cost: "$25.14", a: 68, pa: 61, b: 66, pb: 58 },
    { name: "Claude", plan: "Max 5x", cost: "$1,290.40", a: 41, pa: 47, b: 73, pb: 70 },
    { name: "Antigravity", plan: "Pro", cost: "$88.83", a: 92, pa: 80, b: 85, pb: 77 },
  ];
  let cardI = 0;
  function showCard(i) {
    const d = CARDS[i]; $("#cardName").textContent = d.name; $("#cardPlan").textContent = d.plan; $("#cardCost").textContent = d.cost;
    setRing("#ringA", "#tickA", "#numA", d.a, d.pa); setRing("#ringB", "#tickB", "#numB", d.b, d.pb);
    $$(".p-bar .dots i").forEach((e, n) => e.classList.toggle("on", n === i));
  }
  setTimeout(() => showCard(0), 400);
  let saved = 1284, api = 1404;
  if (!reduced) {
    setInterval(() => { cardI = (cardI + 1) % CARDS.length; showCard(cardI); hero.tx = 0.9; hero.ty = 0; hero.nextGlance = performance.now() / 1000 + 1.4; }, 5200);
    // 省的钱变多：数字跳一下，宠物得意、撒金币
    setInterval(() => {
      const add = 1 + Math.floor(Math.random() * 4); saved += add; api += add;
      $("#heroSaved").textContent = fmt(saved); $("#heroApi").textContent = fmt(api);
      $("#hudLoad").textContent = 40 + Math.floor(Math.random() * 40);
      if (!hero.temp || hero.temp.until < performance.now()) { hero.react("smug", 1500); hero.emit("coin", 6); }
    }, 7300);
  }
  // 示波器
  const scope = $("#scopePath");
  TP.ticks = TP.ticks || [];
  let scopeN = 0;
  TP.ticks.push((time) => {
    if (reduced && scopeN) return; if (scopeN++ % 2) return;
    let d = "";
    for (let x = 0; x <= 300; x += 6) {
      const y = 15 + Math.sin(x * 0.05 + time * 2.2) * 5 + Math.sin(x * 0.13 - time * 3.1) * 3 + Math.sin(x * 0.31 + time * 5) * 1.5;
      d += (x ? "L" : "M") + x + "," + y.toFixed(1);
    }
    scope.setAttribute("d", d);
  });

  /* ---------- 账本：滚动到时数字跑起来 ---------- */
  const BARS = [["Claude Code", 1290.4], ["Antigravity", 88.83], ["Codex", 25.14]];
  $("#lgBars").innerHTML = BARS.map(([n, v]) => `<div class="lbar"><span>${n}</span><span class="track"><span class="fill" data-w="${(v / 1290.4) * 100}"></span></span><span class="amt">$${fmt(v, 2)}</span></div>`).join("");
  // 回本称号，门槛和 App 里一样（ios/TokenPet/Dashboard/ShareCard.swift 的 PayoffBadge）；演示数据 11.7× 落在第 4 档
  const TIERS = ["<1×", "1×", "2×", "5×", "10×", "30×", "99×"], DEMO_TIER = 4;
  onLang.push(() => {
    $("#lgTiers").innerHTML = TIERS.map((x, i) => `<li class="${i === DEMO_TIER ? "on" : i < DEMO_TIER ? "past" : ""}"><b>${t("tier." + i)}</b><small>${x}</small></li>`).join("");
  });
  function countUp(el, to, d, ms = 1600) {
    if (reduced) { el.textContent = fmt(to, d); return; }
    const t0 = performance.now();
    (function step(now) { const p = Math.min(1, (now - t0) / ms), e = 1 - Math.pow(1 - p, 4); el.textContent = fmt(to * e, d); if (p < 1) requestAnimationFrame(step); })(t0);
  }
  function runLedger() {
    countUp($("#lgApi"), 1404.37, 2); countUp($("#lgSaved"), 1284.37, 2, 2100); countUp($("#lgX"), 11.7, 1, 2100);
    $$("#lgBars .fill").forEach((f) => (f.style.width = Math.max(2, f.dataset.w) + "%"));
  }

  /* ---------- 会话演示 ---------- */
  const watch = new TP.Pet($("#watchPet"), { bare: true, follow: false });
  const STEPS = [
    { rows: ["work", "work", "work"], log: "3 sessions running", dev: "work" },
    { rows: ["need", "work", "work"], log: "claude: permission requested → Bash(npm run migrate)", dev: "need", notif: "sess.n1", mood: "worried" },
    { rows: ["work", "work", "work"], log: "approved from phone", dev: "work", mood: "idle" },
    { rows: ["work", "done", "work"], log: "codex: turn complete (4m 12s)", dev: "done", notif: "sess.n2", mood: "happy" },
    { rows: ["done", "done", "done"], log: "all sessions idle", dev: "done", notif: "sess.n3", mood: "starry" },
  ];
  let stepI = 0;
  function showStep() {
    const s = STEPS[stepI];
    ["#rowA", "#rowB", "#rowC"].forEach((id, i) => { const r = $(id); r.dataset.s = s.rows[i]; $(".st", r).textContent = t("sess." + s.rows[i]); });
    $("#termLog").textContent = s.log;
    const working = s.rows.filter((x) => x === "work").length;
    const label = s.dev === "work" ? `${working} · ${t("sess.work")}` : t("sess." + s.dev);
    $("#sIsland").dataset.s = s.dev; $("#sIslandTxt").textContent = label;
    $("#sWatchTxt").dataset.s = s.dev; $("#sWatchTxt").textContent = label;
    $("#sNotif").classList.toggle("on", !!s.notif); if (s.notif) $("#sNotifTxt").textContent = t(s.notif);
    watch.setMood(s.mood || "idle");
  }
  onLang.push(showStep);
  if (!reduced) setInterval(() => { stepI = (stepI + 1) % STEPS.length; showStep(); }, 2800);

  /* ---------- 宠物实验台 ---------- */
  const lab = new TP.Pet($("#labPet"), { style: "visor", onMood: (m) => { $("#labMood").textContent = m.toUpperCase(); markMood(m); } });
  function renderChips() {
    $("#styleChips").innerHTML = STYLES.map((s) => `<button class="chip${s === lab.style ? " on" : ""}" data-style="${s}">${t("st." + s)}${CONCEPT.includes(s) ? '<sup>NEW</sup>' : ""}</button>`).join("");
    $("#themeChips").innerHTML = Object.keys(THEMES).map((k) => `<button class="chip${k === theme ? " on" : ""}" data-theme="${k}"><i class="sw" style="background:${THEMES[k][2] ? `linear-gradient(135deg,${THEMES[k][0]},${THEMES[k][2]})` : THEMES[k][0]};color:${THEMES[k][0]}"></i>${t("th." + k)}${SPECIAL.includes(k) ? "<sup>✦</sup>" : ""}</button>`).join("");
    $("#labStyle").textContent = lab.style.toUpperCase();
  }
  $("#styleChips").addEventListener("click", (e) => { const b = e.target.closest("[data-style]"); if (!b) return; lab.style = b.dataset.style; renderChips(); drawMoodWall(); });
  $("#themeChips").addEventListener("click", (e) => { const b = e.target.closest("[data-theme]"); if (b) setTheme(b.dataset.theme); });

  const wall = $("#moodWall");
  function buildMoodWall() {
    wall.innerHTML = TP.MOODS.map((m) => `<button class="mood${m === lab.mood ? " on" : ""}" data-mood="${m}" title="${t("m." + m)}"><canvas width="128" height="72"></canvas><span>${t("m." + m)}</span></button>`).join("");
    drawMoodWall();
  }
  function drawMoodWall() {
    $$(".mood", wall).forEach((b) => {
      const cv = $("canvas", b), c = cv.getContext("2d");
      TP.drawMoodTile(c, 128, 72, lab.style === "pixel" || lab.style === "ring" ? "visor" : lab.style, b.dataset.mood);
    });
  }
  const markMood = (m) => $$(".mood", wall).forEach((b) => b.classList.toggle("on", b.dataset.mood === m));
  wall.addEventListener("click", (e) => { const b = e.target.closest("[data-mood]"); if (!b) return; lab.setMood(b.dataset.mood); if (b.dataset.mood === "love") lab.emit("heart", 5); });
  onLang.push(renderChips, buildMoodWall, () => {
    $("#gestures").innerHTML = [1, 2, 3, 4, 5, 6].map((i) => { const [a, b] = t("g" + i).split("|"); return `<div class="gest"><b>${a}</b><span>${b}</span></div>`; }).join("");
  });

  /* ---------- 外观解锁价格、下载按钮 ---------- */
  function renderConfig() {
    const lp = $("#looksPrice"); if (lp) { lp.textContent = CFG.looksPrice || t("looks.tbd"); lp.classList.toggle("tbd", !CFG.looksPrice); }
    $$(".dl-btn").forEach((a) => {
      const url = (CFG.downloads || {})[a.dataset.dl];
      if (!a.dataset.label) a.dataset.label = a.textContent;
      if (url) {
        a.href = url; a.classList.remove("off"); a.removeAttribute("aria-disabled");
        // 安卓没上商店，按钮指向 GitHub 源码，不写成“下载”
        const source = a.dataset.dl === "android" && CFG.androidSource;
        a.textContent = source ? t("dl.src") : `${t("dl.get")} · ${a.dataset.label}`;
        a.classList.toggle("ghost", !!source);
        if (/^https?:/.test(url)) { a.target = "_blank"; a.rel = "noopener"; }
      } else { a.removeAttribute("href"); a.classList.add("off"); a.textContent = t("dl.soon"); a.setAttribute("aria-disabled", "true"); }
    });
  }
  onLang.push(renderConfig);

  /* ---------- 滚动出现 ---------- */
  const io = new IntersectionObserver((es) => es.forEach((e) => {
    if (!e.isIntersecting) return; e.target.classList.add("in"); io.unobserve(e.target);
    if (e.target.classList.contains("ledger")) runLedger();
  }), { threshold: 0.06 });
  $$(".reveal").forEach((el) => io.observe(el));

  setTheme("neon"); PAGE.start();
})();
