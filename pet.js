// 宠物渲染：在 canvas 上实时画眼睛。
// 每个表情是一组数值（宽、高、眼皮、笑弧……），切换表情时数值逐帧靠拢，所以表情之间是“融”过去的，不是硬切。
(function () {
  const TAU = Math.PI * 2;
  const TP = (window.TP = window.TP || {});
  TP.theme = { eye: "#2ce8ff", rgb: "44,232,255" };
  TP.MOODS = ["idle", "happy", "giggle", "smug", "love", "starry", "wow", "wink", "shy", "focus", "suspicious", "sleepy", "asleep", "worried", "cry", "angry", "dizzy", "dead"];
  TP.STYLES = ["visor", "core", "pixel", "ring", "cat", "crt", "mecha"];
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  /* ---------- 表情参数 ----------
     w/h 宽高倍数；lo/li 上眼皮在外侧/内侧盖住多少（0～1）；bo/bi 下眼皮；
     smile 下方挖出笑弧；sleep 上方挖出睡弧；ox/oy 眼神偏移；blush 腮红；tear 眼泪；pupil 瞳孔大小；jit 抖动 */
  const BASE = { w: 1, h: 1, lo: 0, li: 0, bo: 0, bi: 0, smile: 0, sleep: 0, ox: 0, oy: 0, blush: 0, tear: 0, pupil: 1, jit: 0 };
  const KEYS = Object.keys(BASE);
  const SMILE = { w: 1.15, h: 0.62, smile: 1 };
  const M = {
    idle: {},
    happy: { ...SMILE, blush: 0.7 },
    giggle: { w: 1.2, h: 0.52, smile: 1, blush: 1, jit: 1 },
    smug: { w: 1.15, h: 0.82, lo: 0.24, li: 0.46 },
    love: { glyph: "heart", blush: 0.9 },
    starry: { glyph: "star", blush: 0.4 },
    wow: { w: 1.12, h: 1.22, pupil: 0.55 },
    wink: (s) => (s > 0 ? { ...SMILE, blush: 0.6 } : { blush: 0.6 }),
    shy: { w: 0.9, h: 0.72, lo: 0.14, li: 0.14, ox: 0.55, oy: 0.5, blush: 1 },
    focus: { w: 1.25, h: 0.5, li: 0.3, pupil: 0.7 },
    suspicious: (s) => (s < 0 ? { h: 0.85, lo: 0.5, li: 0.5, bo: 0.16, bi: 0.16 } : { w: 1.05, h: 1.05, lo: 0.1, li: 0.1 }),
    sleepy: { w: 1.1, h: 0.8, lo: 0.55, li: 0.55 },
    asleep: { w: 1.15, h: 0.5, sleep: 1 },
    worried: { lo: 0.42, li: 0.06 },
    cry: { h: 0.9, lo: 0.4, li: 0.05, tear: 1 },
    angry: { w: 1.05, h: 0.9, lo: 0.04, li: 0.5, pupil: 0.5 },
    dizzy: { glyph: "spiral" },
    dead: { glyph: "x" },
  };
  const spec = (mood, s) => { const m = M[mood] || {}; return typeof m === "function" ? m(s) : m; };
  const target = (mood, s) => Object.assign({}, BASE, spec(mood, s));
  const glyphOf = (mood) => spec(mood, 1).glyph || spec(mood, -1).glyph || null;

  function rr(c, x, y, w, h, r) { c.beginPath(); if (c.roundRect) c.roundRect(x, y, w, h, r); else c.rect(x, y, w, h); }
  function poly(c, pts) { c.beginPath(); pts.forEach((p, i) => (i ? c.lineTo(p[0], p[1]) : c.moveTo(p[0], p[1]))); c.closePath(); }
  function cut(c, draw) { c.save(); c.globalCompositeOperation = "destination-out"; c.fillStyle = c.strokeStyle = "#000"; draw(); c.restore(); }

  // 各造型的眼睛尺寸（相对面板）
  function geom(W, H, style) {
    const k = style === "core" ? 1.5 : style === "ring" ? 0.62 : 1;
    return { ew: W * 0.17 * k, eh: H * 0.4 * k, gap: style === "core" ? 0 : W * 0.23 };
  }

  // 眼睛本体。s：-1 左眼，1 右眼
  function drawSolid(c, style, s, p, ew, eh, blink) {
    let w = ew * p.w, hh = Math.max(eh * p.h * blink, ew * 0.16);
    const single = style === "core";
    if (style === "cat") {
      const W2 = w * 0.82, H2 = hh / 2;
      c.beginPath(); c.moveTo(-W2, 0); c.quadraticCurveTo(0, -H2 * 2.05, W2, 0); c.quadraticCurveTo(0, H2 * 2.05, -W2, 0); c.fill();
      cut(c, () => { c.beginPath(); c.ellipse(0, 0, Math.max(w * 0.035, w * 0.13 * p.pupil), H2 * 0.82, 0, 0, TAU); c.fill(); }); // 竖瞳
    } else if (style === "mecha") {
      w *= 1.3; hh = Math.max(hh * 0.8, ew * 0.16);
      const a = w / 2, b = hh / 2, k = Math.min(w, hh) * 0.36;
      poly(c, [[-a * s, -b], [(a - k) * s, -b], [a * s, -b + k], [a * s, b], [(-a + k) * s, b], [-a * s, b - k]]); c.fill();
      cut(c, () => c.fillRect(s * w * 0.14 - w * 0.03, -b, w * 0.06, hh)); // 分段缝
    } else if (style === "crt") {
      rr(c, -w / 2, -hh / 2, w, hh, Math.min(w, hh) * 0.2); c.fill();
    } else if (single) {
      const R = eh * 0.44 * p.w, ry = Math.max(R * Math.min(1.25, p.h) * blink, ew * 0.08), q = ry / R;
      c.beginPath(); c.ellipse(0, 0, R, ry, 0, 0, TAU); c.fill();
      cut(c, () => { c.lineWidth = R * 0.15; c.beginPath(); c.ellipse(0, 0, R * (0.5 + 0.22 * p.pupil), R * (0.5 + 0.22 * p.pupil) * q, 0, 0, TAU); c.stroke(); }); // 镜头的暗环
      w = R * 2; hh = ry * 2;
    } else {
      rr(c, -w / 2, -hh / 2, w, hh, Math.min(w, hh) * 0.42); c.fill();
    }
    // 眼皮和弧线：从眼睛上挖掉
    const H2 = hh / 2, X = w * 0.9, far = eh * 2;
    let lo = p.lo, li = p.li, bo = p.bo, bi = p.bi;
    if (single) { lo = li = (lo + li) / 2; bo = bi = (bo + bi) / 2; }
    if (lo > 0.01 || li > 0.01) cut(c, () => { poly(c, [[s * X, -H2 - far], [-s * X, -H2 - far], [-s * X, -H2 + li * hh], [s * X, -H2 + lo * hh]]); c.fill(); });
    if (bo > 0.01 || bi > 0.01) cut(c, () => { poly(c, [[s * X, H2 + far], [-s * X, H2 + far], [-s * X, H2 - bi * hh], [s * X, H2 - bo * hh]]); c.fill(); });
    if (p.smile > 0.02) cut(c, () => { c.beginPath(); c.ellipse(0, H2 * 0.9, w * 0.34 * Math.min(1, p.smile * 1.6), H2 * 1.35 * p.smile, 0, 0, TAU); c.fill(); });
    if (p.sleep > 0.02) cut(c, () => { c.beginPath(); c.ellipse(0, -H2 * 0.9, w * 0.34 * Math.min(1, p.sleep * 1.6), H2 * 1.35 * p.sleep, 0, 0, TAU); c.fill(); });
    return { w, hh };
  }

  // 特殊符号眼：爱心、星星、转圈、叉
  function drawGlyph(c, type, s, ew, t) {
    c.lineCap = "round"; c.lineJoin = "round";
    if (type === "heart") {
      const k = ew * 0.78 * (1 + 0.06 * Math.sin(t * 6));
      c.beginPath(); c.moveTo(0, k * 0.8);
      c.bezierCurveTo(-k * 1.5, -k * 0.2, -k * 0.6, -k * 1.15, 0, -k * 0.35);
      c.bezierCurveTo(k * 0.6, -k * 1.15, k * 1.5, -k * 0.2, 0, k * 0.8); c.fill();
    } else if (type === "star") {
      const R = ew * 0.85, r = R * 0.42; c.rotate(Math.sin(t * 2) * 0.15); c.beginPath();
      for (let i = 0; i < 10; i++) { const a = -Math.PI / 2 + (i * TAU) / 10, q = i % 2 ? r : R; c.lineTo(Math.cos(a) * q, Math.sin(a) * q); }
      c.closePath(); c.fill();
    } else if (type === "spiral") {
      c.rotate(t * 5 * s); c.lineWidth = ew * 0.17; c.beginPath();
      for (let a = 0; a < TAU * 2.6; a += 0.25) { const q = (a / (TAU * 2.6)) * ew * 0.7; c.lineTo(Math.cos(a) * q, Math.sin(a) * q); }
      c.stroke();
    } else if (type === "x") {
      const k = ew * 0.5; c.lineWidth = ew * 0.24; c.beginPath();
      c.moveTo(-k, -k); c.lineTo(k, k); c.moveTo(k, -k); c.lineTo(-k, k); c.stroke();
    }
  }

  // 给画好的眼睛上色：单色、渐变、流光
  function paint(c, W, H, th, t) {
    c.save(); c.globalCompositeOperation = "source-atop";
    let g = th.eye;
    if (th.fx === "holo") {
      const m = 0.5 + 0.28 * Math.sin(t * 1.3);
      g = c.createLinearGradient(0, 0, W, H);
      g.addColorStop(0, th.eye); g.addColorStop(Math.max(0.05, m - 0.22), th.eye2); g.addColorStop(m, "#ff7ad9"); g.addColorStop(Math.min(0.95, m + 0.22), th.eye2); g.addColorStop(1, th.eye);
    } else if (th.eye2) {
      g = c.createLinearGradient(0, H * 0.22, 0, H * 0.78); g.addColorStop(0, th.eye); g.addColorStop(1, th.eye2);
    }
    c.fillStyle = g; c.fillRect(0, 0, W, H);
    if (th.fx === "shine") { // 一道扫过去的高光
      const x = (((t * 0.45) % 1.7) - 0.35) * W, b = c.createLinearGradient(x, 0, x + W * 0.2, H * 0.3);
      b.addColorStop(0, "rgba(255,255,255,0)"); b.addColorStop(0.5, "rgba(255,255,255,.9)"); b.addColorStop(1, "rgba(255,255,255,0)");
      c.fillStyle = b; c.fillRect(0, 0, W, H);
    }
    c.restore();
  }

  // 把一对眼睛画进 W×H 的区域。o：{style, P:{-1,1}, g, glyph, lx, ly, blink, t}
  function renderEyes(c, W, H, o) {
    const th = TP.theme, style = o.style, { ew, eh, gap } = geom(W, H, style), t = o.t || 0;
    c.clearRect(0, 0, W, H); c.fillStyle = c.strokeStyle = "#fff";
    const sides = style === "core" ? [1] : [-1, 1], marks = [];
    for (const s of sides) {
      const p = o.P[s], blink = o.blink == null ? 1 : o.blink;
      const x = W / 2 + (gap ? s * gap : 0) + ((o.lx || 0) + p.ox) * W * 0.07;
      const y = H / 2 + ((o.ly || 0) + p.oy) * H * 0.09 + (p.jit ? Math.sin(t * 20) * eh * 0.05 * p.jit : 0);
      c.save(); c.translate(x, y);
      if (style === "cat") c.rotate(-s * 0.16);
      const g = o.g || 0;
      if (g < 0.97) {
        c.save(); c.scale(1 - g, 1 - g); const d = drawSolid(c, style, s, p, ew, eh, blink); c.restore();
        if (g < 0.4 && d.hh > ew * 0.5 && p.smile < 0.3 && p.sleep < 0.3) marks.push([x - d.w * 0.2, y - d.hh * 0.28 + Math.max(p.lo, p.li) * d.hh * 0.6, d.w * 0.09]);
      }
      if (g > 0.03 && o.glyph) { c.save(); c.scale(g, g); drawGlyph(c, o.glyph, s, ew, t); c.restore(); }
      c.restore();
    }
    if (style === "crt") { // 扫描线
      const per = Math.max(3, H * 0.05), off = (t * per * 1.4) % per;
      cut(c, () => { for (let y = -per + off; y < H; y += per) c.fillRect(0, y, W, per * 0.36); });
    }
    paint(c, W, H, th, t);
    if (style === "visor" || style === "ring" || style === "pixel") { c.fillStyle = "rgba(255,255,255,.88)"; for (const [x, y, r] of marks) { c.beginPath(); c.arc(x, y, r, 0, TAU); c.fill(); } }
  }

  // 腮红和眼泪：画在眼睛外面
  function drawExtras(c, px, py, pw, ph, o) {
    const { ew, eh, gap } = geom(pw, ph, o.style), t = o.t || 0;
    for (const s of [-1, 1]) {
      const p = o.P[s], cx = px + pw / 2 + (gap ? s * gap : s * ew * 0.9), cy = py + ph / 2;
      if (p.blush > 0.03) {
        c.save(); c.globalAlpha = p.blush * 0.6; c.fillStyle = "#ff5aa5"; c.shadowColor = "#ff5aa5"; c.shadowBlur = ew * 0.5;
        c.beginPath(); c.ellipse(cx + s * ew * 0.5, cy + eh * 0.62, ew * 0.36, ew * 0.15, 0, 0, TAU); c.fill(); c.restore();
      }
      if (p.tear > 0.03) {
        const f = (t * 0.9 + (s > 0 ? 0.45 : 0)) % 1, r = ew * 0.16;
        c.save(); c.globalAlpha = p.tear * (1 - f) * 0.9; c.fillStyle = "#8fdcff"; c.shadowColor = "#8fdcff"; c.shadowBlur = r;
        c.translate(cx - s * ew * 0.1, cy + eh * 0.5 + f * eh * 0.7); c.beginPath(); c.moveTo(0, -r * 1.6); c.quadraticCurveTo(r * 1.2, r * 0.3, 0, r); c.quadraticCurveTo(-r * 1.2, r * 0.3, 0, -r * 1.6); c.fill(); c.restore();
      }
    }
  }

  // 表情墙的小图：静态画一格
  const tileLayer = document.createElement("canvas");
  TP.drawMoodTile = function (c, W, H, style, mood) {
    tileLayer.width = W; tileLayer.height = H;
    const o = { style, P: { "-1": target(mood, -1), 1: target(mood, 1) }, g: glyphOf(mood) ? 1 : 0, glyph: glyphOf(mood), t: 0.4 };
    renderEyes(tileLayer.getContext("2d"), W, H, o);
    c.clearRect(0, 0, W, H); c.save(); c.shadowColor = TP.theme.eye; c.shadowBlur = 8; c.drawImage(tileLayer, 0, 0); c.restore();
    drawExtras(c, 0, 0, W, H, o);
  };

  // 面板外形
  function platePath(c, style, px, py, pw, ph, inset) {
    const x = px + inset, y = py + inset, w = pw - inset * 2, h = ph - inset * 2;
    if (style === "core") { c.beginPath(); c.arc(px + pw / 2, py + ph / 2, ph * 0.56 - inset, 0, TAU); }
    else if (style === "mecha") { const k = h * 0.24, j = h * 0.08; poly(c, [[x + k, y], [x + w - j, y], [x + w, y + j], [x + w, y + h - k], [x + w - k, y + h], [x + j, y + h], [x, y + h - j], [x, y + k]]); }
    else rr(c, x, y, w, h, h * (style === "crt" ? 0.14 : style === "cat" ? 0.36 : 0.3));
  }

  const RAIN = "01ｱｲｳｴｵｶｷｸ<>/{}";
  class Pet {
    constructor(canvas, opt = {}) {
      this.cv = canvas; this.c = canvas.getContext("2d");
      this.layer = document.createElement("canvas"); this.lc = this.layer.getContext("2d", { willReadFrequently: true });
      this.style = opt.style || "visor"; this.mood = opt.mood || "idle";
      this.follow = opt.follow !== false; this.bare = !!opt.bare; this.onMood = opt.onMood || null;
      this.lx = this.ly = this.tx = this.ty = 0; this.bounce = 0; this.temp = null;
      this.P = { "-1": target(this.mood, -1), 1: target(this.mood, 1) }; this.g = 0; this.glyph = null;
      this.nextBlink = 1.5; this.blinkStart = -9; this.nextGlance = 4; this.parts = []; this.taps = [];
      this.visible = true; this.w = this.h = 0;
      if (opt.interactive !== false) this.bind();
      new ResizeObserver(() => this.resize()).observe(canvas);
      new IntersectionObserver((es) => (this.visible = es[0].isIntersecting)).observe(canvas);
      this.resize(); TP.pets = TP.pets || []; TP.pets.push(this);
    }
    resize() {
      const d = Math.min(window.devicePixelRatio || 1, 2), r = this.cv.getBoundingClientRect();
      this.w = this.cv.clientWidth || r.width; this.h = this.cv.clientHeight || r.height; this.d = d;
      this.cv.width = Math.max(1, Math.round(this.w * d)); this.cv.height = Math.max(1, Math.round(this.h * d));
    }
    get cur() { return this.temp && this.temp.until > performance.now() ? this.temp.mood : this.mood; }
    react(mood, ms = 1600) { this.temp = { mood, until: performance.now() + ms }; this.onMood && this.onMood(mood); setTimeout(() => this.onMood && this.onMood(this.cur), ms + 30); }
    setMood(m) { this.mood = m; this.temp = null; this.onMood && this.onMood(m); }
    emit(type, n) {
      for (let i = 0; i < n; i++) this.parts.push({ type, x: this.w / 2 + (Math.random() - 0.5) * this.w * 0.4, y: this.h * 0.45, vx: (Math.random() - 0.5) * 3, vy: -2 - Math.random() * 3, life: 1, s: 0.8 + Math.random() * 0.6 });
    }
    bind() {
      const cv = this.cv; let downAt = 0, held = false, holdTimer;
      cv.addEventListener("pointerdown", () => {
        downAt = performance.now(); held = false;
        holdTimer = setTimeout(() => { held = true; this.react("happy", 60000); }, 450);
      });
      const up = () => {
        clearTimeout(holdTimer); if (!downAt) return; downAt = 0;
        if (held) { this.react("love", 1800); this.emit("heart", 7); return; }
        const now = performance.now(); this.taps = this.taps.filter((x) => now - x < 1500); this.taps.push(now);
        const n = this.taps.length;
        if (n >= 5) { this.react("angry", 2200); this.taps = []; this.bounce = -0.6; }
        else if (n >= 2 && now - this.taps[n - 2] < 340) { this.react("giggle", 1500); this.emit("spark", 12); this.bounce = 1.2; }
        else { this.blinkStart = now / 1000; this.bounce = 1; }
      };
      cv.addEventListener("pointerup", up); cv.addEventListener("pointerleave", () => { if (held) up(); else { clearTimeout(holdTimer); downAt = 0; } });
      cv.addEventListener("contextmenu", (e) => e.preventDefault());
    }
    look(px, py) {
      if (!this.follow) return;
      const r = this.cv.getBoundingClientRect();
      const dx = (px - (r.left + r.width / 2)) / Math.max(r.width, 260), dy = (py - (r.top + r.height / 2)) / Math.max(r.height, 260);
      this.tx = Math.max(-1, Math.min(1, dx * 1.6)); this.ty = Math.max(-1, Math.min(1, dy * 1.6)); this.nextGlance = performance.now() / 1000 + 5;
    }
    // 表情参数逐帧靠拢目标；符号眼先缩回去再换
    blend(mood) {
      const k = reduced ? 1 : 0.2, tg = glyphOf(mood);
      if (tg !== this.glyph) { this.g += (0 - this.g) * (reduced ? 1 : 0.34); if (this.g < 0.06) { this.glyph = tg; this.g = 0; } }
      else this.g += ((tg ? 1 : 0) - this.g) * (reduced ? 1 : 0.24);
      for (const s of [-1, 1]) { const T = target(mood, s), P = this.P[s]; for (const key of KEYS) P[key] += (T[key] - P[key]) * k; }
    }
    draw(t) {
      if (!this.visible || this.w < 4) return;
      const c = this.c, w = this.w, h = this.h, th = TP.theme, mood = this.cur, style = this.style;
      c.setTransform(this.d, 0, 0, this.d, 0, 0); c.clearRect(0, 0, w, h);
      this.blend(mood);

      // 自己找事做：隔几秒随便看一眼
      if (t > this.nextGlance) { this.tx = (Math.random() - 0.5) * 1.6; this.ty = (Math.random() - 0.5) * 0.8; this.nextGlance = t + 2.5 + Math.random() * 4; if (Math.random() < 0.4) this.tx = this.ty = 0; }
      if (mood === "asleep" || mood === "dead" || mood === "dizzy") { this.tx *= 0.9; this.ty *= 0.9; }
      this.lx += (this.tx - this.lx) * 0.12; this.ly += (this.ty - this.ly) * 0.12;
      if (t > this.nextBlink) { this.blinkStart = t; this.nextBlink = t + 2 + Math.random() * 4; }
      const bp = (t - this.blinkStart) / 0.16; const blink = bp >= 0 && bp < 1 ? 1 - Math.sin(Math.PI * bp) : 1;
      this.bounce *= 0.86;
      const shake = mood === "angry" ? Math.sin(t * 50) * w * 0.006 : 0;
      const bob = (reduced ? 0 : Math.sin(t * 1.6) * h * 0.014) - this.bounce * h * 0.045;

      const round = style === "core";
      let pw = Math.min(w * 0.82, h * 1.2), ph = pw / 1.42;
      if (this.bare) { pw = Math.min(w * 0.96, h * 1.5); ph = pw / 1.42; }
      if (round) { pw *= 0.8; ph *= 0.8; }
      const px = (w - pw) / 2 + shake, py = (h - ph) / 2 + bob, cx = px + pw / 2, cy = py + ph / 2;
      const hasPlate = !this.bare && style !== "ring";

      // 地面的光
      if (!this.bare) {
        const gy = h * 0.5 + ph * 0.62, g = c.createRadialGradient(cx, gy, 0, cx, gy, pw * 0.42);
        g.addColorStop(0, `rgba(${th.rgb},.28)`); g.addColorStop(1, `rgba(${th.rgb},0)`);
        c.save(); c.translate(0, gy); c.scale(1, 0.16); c.translate(0, -gy); c.fillStyle = g; c.fillRect(cx - pw, 0, pw * 2, h * 3); c.restore();
      }

      if (hasPlate) {
        const lw = Math.max(1.5, ph * 0.014);
        c.save(); c.shadowColor = `rgba(${th.rgb},.7)`; c.shadowBlur = ph * 0.14; c.fillStyle = "#060a12"; c.strokeStyle = `rgba(${th.rgb},.85)`; c.lineWidth = lw; c.lineJoin = "round";
        if (style === "cat") for (const s of [-1, 1]) { // 猫耳
          poly(c, [[cx + s * pw * 0.42, py + ph * 0.22], [cx + s * pw * 0.36, py - ph * 0.2], [cx + s * pw * 0.14, py + ph * 0.04]]); c.fill(); c.stroke();
        }
        platePath(c, style, px, py, pw, ph, 0); c.fill(); c.stroke(); c.restore();
        c.save(); c.strokeStyle = `rgba(${th.rgb},.16)`; c.lineWidth = 1; platePath(c, style, px, py, pw, ph, ph * 0.05); c.stroke(); c.restore();
        if (round) { // 环绕的轨道
          c.save(); c.strokeStyle = `rgba(${th.rgb},.7)`; c.lineWidth = lw; c.lineCap = "round";
          for (let i = 0; i < 3; i++) { const a = t * (0.5 + i * 0.2) * (i % 2 ? -1 : 1) + i * 2; c.beginPath(); c.arc(cx, cy, ph * (0.64 + i * 0.045), a, a + 0.9 + i * 0.3); c.stroke(); }
          c.restore();
        }
        if (th.fx === "rain") { // 代码雨
          c.save(); platePath(c, style, px, py, pw, ph, ph * 0.03); c.clip();
          const cols = 15, fs = pw / cols * 0.62; c.font = `${fs}px monospace`; c.textAlign = "center";
          for (let i = 0; i < cols; i++) {
            const sp = 0.25 + ((i * 37) % 10) / 22, head = ((t * sp + (i * 0.37) % 1) % 1.5) * ph;
            for (let j = 0; j < 7; j++) {
              const y = py + head - j * fs * 1.15; if (y < py || y > py + ph) continue;
              c.fillStyle = `rgba(${th.rgb},${(j ? 0.32 : 0.75) * (1 - j / 7)})`;
              c.fillText(RAIN[(i * 7 + j * 3 + Math.floor(t * 6 + i)) % RAIN.length], px + (i + 0.5) * (pw / cols), y);
            }
          }
          c.restore();
        }
        if (style === "crt") { // 屏幕上的细扫描纹
          c.save(); platePath(c, style, px, py, pw, ph, ph * 0.03); c.clip(); c.fillStyle = `rgba(${th.rgb},.05)`;
          for (let y = py; y < py + ph; y += 4) c.fillRect(px, y, pw, 1); c.restore();
        }
      }
      if (style === "ring") {
        c.save(); c.shadowColor = th.eye; c.shadowBlur = ph * 0.1; c.strokeStyle = th.eye; c.lineWidth = ph * 0.035;
        for (const s of [-1, 1]) { c.beginPath(); c.arc(cx + s * pw * 0.23 + this.lx * pw * 0.02, cy + this.ly * ph * 0.03, ph * 0.3, 0, TAU); c.stroke(); }
        c.restore();
      }
      if (style === "mecha" && !this.bare) { // 瞄准框
        const { ew, eh, gap } = geom(pw, ph, style), bw = ew * 1.05, bh = eh * 0.62, q = ew * 0.22;
        c.save(); c.strokeStyle = `rgba(${th.rgb},.55)`; c.lineWidth = Math.max(1, ph * 0.008);
        for (const s of [-1, 1]) for (const [ax, ay] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
          const x = cx + s * gap + ax * bw, y = cy + ay * bh; c.beginPath(); c.moveTo(x - ax * q, y); c.lineTo(x, y); c.lineTo(x, y - ay * q); c.stroke();
        }
        c.restore();
      }

      // 眼睛先画到离屏层，再叠上发光
      const L = this.layer, lc = this.lc, o = { style, P: this.P, g: this.g, glyph: this.glyph, lx: this.lx, ly: this.ly, blink, t };
      if (style === "pixel") {
        const cols = 38, rows = 26;
        if (L.width !== cols) { L.width = cols; L.height = rows; }
        renderEyes(lc, cols, rows, o);
        const data = lc.getImageData(0, 0, cols, rows).data;
        const ix = px + pw * 0.07, iy = py + ph * 0.09, cw = (pw * 0.86) / cols, ch = (ph * 0.82) / rows, sz = Math.min(cw, ch) * 0.8;
        c.fillStyle = `rgba(${th.rgb},.08)`;
        for (let i = 0; i < cols * rows; i++) if (data[i * 4 + 3] <= 110) c.fillRect(ix + (i % cols) * cw, iy + Math.floor(i / cols) * ch, sz, sz);
        c.save(); c.shadowColor = th.eye; c.shadowBlur = sz * 1.6;
        for (let i = 0; i < cols * rows; i++) if (data[i * 4 + 3] > 110) {
          c.fillStyle = `rgb(${data[i * 4]},${data[i * 4 + 1]},${data[i * 4 + 2]})`; c.fillRect(ix + (i % cols) * cw, iy + Math.floor(i / cols) * ch, sz, sz);
        }
        c.restore();
      } else {
        const LW = Math.round(pw * this.d), LH = Math.round(ph * this.d);
        if (L.width !== LW || L.height !== LH) { L.width = LW; L.height = LH; }
        renderEyes(lc, LW, LH, o);
        c.save(); c.shadowColor = th.eye; c.shadowBlur = ph * 0.13 * this.d;
        if (style === "crt" && !reduced) { // 重影和偶尔的错位
          const dx = pw * 0.012; c.globalAlpha = 0.3; c.drawImage(L, px - dx, py, pw, ph); c.drawImage(L, px + dx, py, pw, ph); c.globalAlpha = 1;
          const gl = Math.sin(t * 1.7) > 0.985 ? pw * 0.04 : 0; c.drawImage(L, px + gl, py, pw, ph);
        } else c.drawImage(L, px, py, pw, ph);
        c.restore();
      }
      drawExtras(c, px, py, pw, ph, o);

      // 粒子
      if (mood === "asleep" && Math.random() < 0.02) this.parts.push({ type: "z", x: cx + pw * 0.3, y: py, vx: 0.4, vy: -0.8, life: 1, s: 1 });
      if (th.fx === "ember" && !this.bare && !reduced && Math.random() < 0.12) this.parts.push({ type: "ember", x: cx + (Math.random() - 0.5) * pw * 0.8, y: py + ph * (0.3 + Math.random() * 0.6), vx: (Math.random() - 0.5) * 0.6, vy: -0.6 - Math.random(), life: 0.8, s: 0.5 + Math.random() * 0.7 });
      const u = Math.max(10, ph * 0.11);
      this.parts = this.parts.filter((p) => p.life > 0);
      for (const p of this.parts) {
        p.x += p.vx; p.y += p.vy; p.vy += p.type === "coin" || p.type === "spark" ? 0.16 : p.type === "ember" ? -0.01 : 0.01; p.life -= p.type === "z" ? 0.008 : 0.016;
        c.save(); c.globalAlpha = Math.max(0, Math.min(1, p.life * 1.5)); c.translate(p.x, p.y);
        c.textAlign = "center"; c.textBaseline = "middle";
        if (p.type === "spark" || p.type === "ember") { const col = p.type === "ember" ? th.eye2 || th.eye : th.eye, z = u * (p.type === "ember" ? 0.13 : 0.24) * p.s; c.fillStyle = col; c.shadowColor = col; c.shadowBlur = 8; c.fillRect(-z / 2, -z / 2, z, z); }
        else if (p.type === "coin") { c.fillStyle = "#ffd23f"; c.shadowColor = "#ffd23f"; c.shadowBlur = 10; c.beginPath(); c.arc(0, 0, u * 0.3 * p.s, 0, TAU); c.fill(); c.shadowBlur = 0; c.fillStyle = "#6b4e00"; c.font = `700 ${u * 0.38 * p.s}px sans-serif`; c.fillText("$", 0, u * 0.02); }
        else { c.fillStyle = p.type === "heart" ? "#ff5a8a" : th.eye; c.shadowColor = c.fillStyle; c.shadowBlur = 10; c.font = `700 ${u * 0.7 * p.s}px sans-serif`; c.fillText(p.type === "heart" ? "♥" : "Z", 0, 0); }
        c.restore();
      }
    }
  }
  TP.Pet = Pet;

  window.addEventListener("pointermove", (e) => (TP.pets || []).forEach((p) => p.visible && p.look(e.clientX, e.clientY)), { passive: true });
  function loop(ms) {
    const t = ms / 1000;
    (TP.pets || []).forEach((p) => p.draw(t));
    (TP.ticks || []).forEach((f) => f(t));
    requestAnimationFrame(loop);
  }
  requestAnimationFrame(loop);
})();
