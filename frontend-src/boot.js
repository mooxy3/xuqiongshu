// 开机动画（像素屏版，约 4.9 秒）：整屏一块黑底点阵屏，和她的脸同一种灯（红绿蓝三根竖条、会晕光）。
//   点阵浮出来 → 标志的灯从上往下一颗颗闪亮、“虚穹枢”逐列点亮（停在中间）
//   → 1.4 秒后标志和字一格一格挪到右边（竖屏挪到上面）
//   → 左边（竖屏在下面）出来一个命令行：一行行打字、每行跑完打 [ OK ]，下面一排方块就是进度条
//   → 最后像老显像管关机一样收成一条线再收成一个点，露出界面。
// 有音效（Web Audio 现合成，不下载声音文件）：灯亮、挪动、打字、OK、完成、关机。设置里关了界面音效就不响；
// 浏览器在你点过页面之前不让出声，所以第一次打开常常是静音的，刷新或点一下之后就有声音。
// 只在打开页面时放一次；画不了（没 canvas）或系统设了“减少动画”时，退回原来的 CSS 开场。
(() => {
  const curtain = document.getElementById('curtain');
  if (!curtain || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const canvas = document.createElement('canvas');
  const g = canvas.getContext && canvas.getContext('2d');
  if (!g) return;
  const logoPath = curtain.querySelector('.logo path');
  const logoSvg = curtain.querySelector('.logo');
  const title = (curtain.querySelector('b') || {}).textContent || '';
  curtain.classList.add('pix');
  setTimeout(() => curtain.classList.add('off'), 12000); // 保险：后面不管哪里出错，12 秒后也一定收掉开场、露出界面
  curtain.prepend(canvas);

  const BG = '#050505', OFF = '#161616', ON = '#F2F2F2', DIM = '#6E6E6E';
  const RED = '#E23D2D', AMBER = '#F29A1A', GREEN = '#46C66E';
  const ACCENT = '#D45A3C'; // 命令行的提示符、标题和光标：偏暗的砖红，和界面的点缀色一样
  const MONO = '"Cascadia Mono", Consolas, ui-monospace, monospace';
  const CN = getComputedStyle(document.documentElement).getPropertyValue('--cn') || 'sans-serif';
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  // 页面在后台打开时 innerWidth 可能是 0：退到屏幕大小，画布不能是 0
  const W = innerWidth || document.documentElement.clientWidth || screen.width || 1280;
  const H = innerHeight || document.documentElement.clientHeight || screen.height || 800;
  canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr);
  const C = Math.max(4, Math.min(9, Math.round(Math.min(W, H) / 120))) * dpr; // 一颗灯多大（设备像素）
  const cols = Math.ceil(canvas.width / C), rows = Math.ceil(canvas.height / C);
  const GAP = Math.max(1, Math.round(C * 0.18)), S = C - GAP, ST = S / 3;
  const portrait = W < H * 0.95;

  // 时间表（秒）
  const MOVE_AT = 1.4, MOVE_DUR = 0.5, TERM_AT = 1.75, END = 4.9;

  // ---------- 声音 ----------
  let ac = null;
  let soundOn = true;
  try { soundOn = localStorage.getItem('sfx') !== 'off'; } catch { /* 读不了就默认开 */ }
  if (soundOn) {
    try { ac = new (window.AudioContext || window.webkitAudioContext)(); } catch { ac = null; }
    if (ac && ac.state === 'suspended') ac.resume().catch(() => {});
    const wake = () => { if (ac && ac.state === 'suspended') ac.resume().catch(() => {}); };
    addEventListener('pointerdown', wake, { capture: true, once: true });
    addEventListener('keydown', wake, { capture: true, once: true });
  }
  const audible = () => ac && ac.state === 'running';
  function beep(f0, f1, dur, gain, type = 'square', delay = 0) {
    if (!audible()) return;
    const at = ac.currentTime + delay;
    const o = ac.createOscillator(), v = ac.createGain();
    o.type = type;
    o.frequency.setValueAtTime(f0, at);
    if (f1 !== f0) o.frequency.exponentialRampToValueAtTime(f1, at + dur);
    v.gain.setValueAtTime(0.0001, at);
    v.gain.exponentialRampToValueAtTime(gain, at + 0.006);
    v.gain.exponentialRampToValueAtTime(0.0001, at + dur);
    o.connect(v).connect(ac.destination);
    o.start(at); o.stop(at + dur + 0.02);
  }
  function noise(dur, gain, from, to, delay = 0) {
    if (!audible()) return;
    const at = ac.currentTime + delay;
    const n = Math.max(1, Math.floor(ac.sampleRate * dur));
    const buf = ac.createBuffer(1, n, ac.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < n; i++) d[i] = Math.random() * 2 - 1;
    const src = ac.createBufferSource(); src.buffer = buf;
    const f = ac.createBiquadFilter(); f.type = 'bandpass'; f.Q.value = 1.2;
    f.frequency.setValueAtTime(from, at); f.frequency.exponentialRampToValueAtTime(to, at + dur);
    const v = ac.createGain();
    v.gain.setValueAtTime(0.0001, at);
    v.gain.exponentialRampToValueAtTime(gain, at + dur * 0.3);
    v.gain.exponentialRampToValueAtTime(0.0001, at + dur);
    src.connect(f).connect(v).connect(ac.destination);
    src.start(at); src.stop(at + dur + 0.02);
  }
  const SND = {
    power: () => { beep(55, 110, 0.5, 0.05, 'sawtooth'); noise(0.35, 0.02, 400, 3000); },
    blip: () => beep(1400 + Math.random() * 500, 1400, 0.018, 0.012),
    lock: () => { beep(523, 523, 0.09, 0.03, 'triangle'); beep(784, 784, 0.14, 0.03, 'triangle', 0.08); },
    move: () => noise(0.45, 0.035, 300, 2400),
    key: () => beep(2400 + Math.random() * 800, 1800, 0.012, 0.008),
    ok: () => beep(1046, 1046, 0.05, 0.02, 'square'),
    done: () => { beep(659, 659, 0.12, 0.03, 'triangle'); beep(988, 988, 0.12, 0.03, 'triangle', 0.1); beep(1318, 1318, 0.22, 0.03, 'triangle', 0.2); },
    off: () => { beep(1800, 60, 0.35, 0.03, 'sine'); noise(0.2, 0.02, 3000, 300); },
  };

  // ---------- 标志和字：先在小格子上画一遍，取出亮着的格 ----------
  function cellsOf(w, h, paint) {
    const o = document.createElement('canvas'); o.width = w; o.height = h;
    const c = o.getContext('2d'); c.fillStyle = '#fff'; c.textBaseline = 'middle'; c.textAlign = 'center';
    paint(c, w, h);
    const d = c.getImageData(0, 0, w, h).data, out = [];
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (d[(y * w + x) * 4 + 3] > 110) out.push([x, y]);
    return out;
  }
  const LW = Math.max(24, Math.min(60, Math.floor(cols * (portrait ? 0.5 : 0.3)))), LH = Math.round(LW * 396 / 507);
  const logo = logoPath ? cellsOf(LW, LH, (c) => {
    const [vx, vy, vw, vh] = (logoSvg.getAttribute('viewBox') || '0 0 512 512').split(/\s+/).map(Number);
    c.scale(LW / vw, LH / vh); c.translate(-vx, -vy);
    c.fill(new Path2D(logoPath.getAttribute('d')), 'evenodd');
  }) : [];
  const TH = Math.max(11, Math.round(LW * 0.22)), TW = Math.round(TH * 1.25) * Math.max(1, title.length);
  const text = title ? cellsOf(TW, TH + 2, (c, w, h) => {
    c.font = `700 ${TH}px ${CN}`;
    const step = w / title.length;
    [...title].forEach((ch, i) => c.fillText(ch, step * (i + 0.5), h / 2 + 1));
  }) : [];
  const gap1 = Math.round(TH * 0.5);
  const blockW = Math.max(LW, TW), blockH = LH + gap1 + TH;
  // 起点在正中；终点：横屏在右半边中间，竖屏在上面
  const x0 = Math.floor((cols - blockW) / 2), y0 = Math.floor((rows - blockH) / 2) - 2;
  const x1 = portrait ? x0 : Math.floor(cols * 0.72 - blockW / 2);
  const y1 = portrait ? Math.max(2, Math.floor(rows * 0.1)) : y0;
  const rnd = (i) => { const s = Math.sin(i * 12.9898) * 43758.5453; return s - Math.floor(s); };
  const lights = [];
  logo.forEach(([x, y], i) => lights.push({ x: (blockW - LW) / 2 + x, y, at: 0.15 + (y / LH) * 0.5 + rnd(i) * 0.14 }));
  text.forEach(([x, y], i) => lights.push({ x: (blockW - TW) / 2 + x, y: LH + gap1 + y, at: 0.62 + (x / TW) * 0.3 + rnd(i + 999) * 0.06 }));
  lights.forEach((l) => { l.x = Math.round(l.x); });

  // ---------- 命令行 ----------
  let version = '';
  try {
    fetch('/api/config', { credentials: 'same-origin' }).then((r) => (r.ok ? r.json() : null)).then((j) => { if (j && j.version) version = j.version; }).catch(() => {});
  } catch { /* 没有也行 */ }
  const LINES = [
    ['boot --hub', '', ''],
    ['检查显示', 'PIXEL 80×54', ''],
    ['载入神经元', '', ''],
    ['接通隧道', '', ''],
    ['唤醒脑区', '海马 · 颞叶 · 杏仁核', ''],
    ['对上她的钟', 'CLOCK', ''],
    ['建立连接', 'LINK', ''],
  ];
  const STEP = (END - 0.9 - TERM_AT) / LINES.length; // 每行占多久
  const tx = portrait ? Math.round(W * 0.08) : Math.round(W * 0.07);
  const tw = portrait ? W - tx * 2 : Math.round(W * 0.5) - tx;
  const fs = Math.round(Math.max(11, Math.min(16, Math.min(W, H) / 46)));
  const lh = Math.round(fs * 1.75);
  const termH = lh * (LINES.length + 4);
  const ty = portrait ? Math.round(Math.max((y1 + blockH + 4) * C / dpr, H * 0.42)) : Math.round((H - termH) / 2);
  // 进度条：命令行最下面一排方块（灯）
  const barCol = Math.round(tx * dpr / C), barRow = Math.round((ty + lh * (LINES.length + 2.2)) * dpr / C);
  const BAR = Math.max(12, Math.min(Math.round(tw * dpr / C) - 6, 80));

  // ---------- 灭着的点阵：缓存成一张 ----------
  const base = document.createElement('canvas'); base.width = canvas.width; base.height = canvas.height;
  const rgbOf = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  function lamp(c, x, y, color, a = 1, under = 0.25) {
    const [r, gg, b] = rgbOf(color).map((v) => Math.min(255, Math.round(v * (under ? 1.5 : 1))));
    const px = x * C + GAP / 2, py = y * C + GAP / 2;
    if (under) { c.globalAlpha = a * under; c.fillStyle = color; c.fillRect(px, py, S, S); }
    c.globalAlpha = a;
    c.fillStyle = `rgb(${r},0,0)`; c.fillRect(px, py, ST - 0.4, S);
    c.fillStyle = `rgb(0,${gg},0)`; c.fillRect(px + ST, py, ST - 0.4, S);
    c.fillStyle = `rgb(0,0,${b})`; c.fillRect(px + ST * 2, py, ST - 0.4, S);
    c.globalAlpha = 1;
  }
  {
    const b = base.getContext('2d');
    b.fillStyle = BG; b.fillRect(0, 0, base.width, base.height);
    b.globalCompositeOperation = 'lighter';
    for (let y = 0; y < rows; y++) for (let x = 0; x < cols; x++) lamp(b, x, y, OFF, 1, 0);
    b.globalCompositeOperation = 'source-over';
    b.fillStyle = 'rgba(0,0,0,.25)';
    for (let y = 0; y < base.height; y += 3 * dpr) b.fillRect(0, y, base.width, dpr);
    const r = Math.hypot(base.width, base.height) / 2;
    const vg = b.createRadialGradient(base.width / 2, base.height / 2, r * 0.35, base.width / 2, base.height / 2, r);
    vg.addColorStop(0, 'rgba(0,0,0,0)'); vg.addColorStop(1, 'rgba(0,0,0,.7)');
    b.fillStyle = vg; b.fillRect(0, 0, base.width, base.height);
  }
  // 亮着的灯：每种颜色、亮度先画成一个小图，之后每帧直接贴（比每颗灯画三根竖条快得多）
  const sprites = new Map();
  function sprite(color, a) {
    const key = `${color}|${Math.round(a * 20)}`;
    let s = sprites.get(key);
    if (!s) {
      s = document.createElement('canvas'); s.width = Math.ceil(C); s.height = Math.ceil(C);
      lamp(s.getContext('2d'), 0, 0, color, Math.round(a * 20) / 20);
      sprites.set(key, s);
    }
    return s;
  }
  // 辉光：在 1/4 大小的画布上画、在小画布里模糊，再放大贴回去（模糊整屏大图是最费的一步）
  const Q = 4;
  const small = () => { const c = document.createElement('canvas'); c.width = Math.ceil(canvas.width / Q); c.height = Math.ceil(canvas.height / Q); return c; };
  const glow = small(), gl = glow.getContext('2d');
  const glowA = small(), gA = glowA.getContext('2d');
  const glowB = small(), gB = glowB.getContext('2d');
  const canBlur = 'filter' in gA;
  const ease = (k) => (k <= 0 ? 0 : k >= 1 ? 1 : 1 - (1 - k) ** 3);
  const barColor = (k) => (k < 0.5 ? RED : k < 0.8 ? AMBER : GREEN);

  // 声音按时间点只响一次
  const fired = new Set();
  const once = (key, fn) => { if (!fired.has(key)) { fired.add(key); fn(); } };
  let lastBlip = 0, typedBefore = 0;

  // 时间按帧累加，一帧最多算 1/20 秒：页面忙着加载、卡了一下时动画停在那儿等，而不是直接跳到后面
  // 真的卡太久（超过 9 秒），就直接收尾，不让开场挡着
  const t0 = performance.now();
  let t = 0, last = t0, ended = false;
  function finish() {
    if (ended) return;
    ended = true;
    once('off', SND.off);
    curtain.classList.add('off'); // 关机收线的动画由 CSS 放（0.5 秒），界面跟着出来
  }
  function frame(now) {
    t += Math.min(0.05, Math.max(0, (now - last) / 1000));
    last = now;
    if ((now - t0) / 1000 > 9) t = Math.max(t, END);
    if (t >= END - 0.5) finish();
    if (t > END || !curtain.isConnected) return;
    requestAnimationFrame(frame);
    once('power', SND.power);
    g.globalCompositeOperation = 'source-over'; g.globalAlpha = 1;
    g.fillStyle = BG; g.fillRect(0, 0, canvas.width, canvas.height);
    g.globalAlpha = Math.min(1, t / 0.2); g.drawImage(base, 0, 0); g.globalAlpha = 1;

    // 标志：先在中间亮起来，再一格一格挪到右边（竖屏挪到上面）
    const k = ease((t - MOVE_AT) / MOVE_DUR);
    if (t >= MOVE_AT) once('move', SND.move);
    const bx = Math.round(x0 + (x1 - x0) * k), by = Math.round(y0 + (y1 - y0) * k);
    const lit = [];
    let newest = 0;
    for (const l of lights) {
      if (t < l.at) continue;
      const since = t - l.at;
      newest = Math.max(newest, l.at);
      if (since < 0.07 && Math.floor(since * 90) % 2) continue; // 刚亮时闪两下
      lit.push([bx + l.x, by + l.y, ON, since < 0.12 ? 1 : 0.92]);
    }
    if (t < 0.95 && newest > lastBlip + 0.05) { lastBlip = newest; SND.blip(); }
    if (t >= 0.95) once('lock', SND.lock);

    // 命令行进度：第几行、这一行打到第几个字
    const tt = t - TERM_AT;
    const lineNow = tt < 0 ? -1 : Math.min(LINES.length, Math.floor(tt / STEP));
    const p = tt < 0 ? 0 : Math.min(1, tt / (STEP * LINES.length));
    // 进度条（灯）：命令行下面一排，跟着行数走
    if (tt >= 0) {
      const done = Math.round(p * BAR);
      for (let i = 0; i < BAR; i++) {
        if (i < done) lit.push([barCol + i, barRow, barColor(i / BAR), 1]);
        else lit.push([barCol + i, barRow, '#2A2A2A', 0.6]);
      }
    }
    // 一道红色扫描线，开头扫一遍
    if (t < 1.3) { const sy = Math.floor((t / 1.3) * rows); for (let x = 0; x < cols; x++) lit.push([x, sy, RED, 0.5]); }

    if (canBlur) {
      gl.clearRect(0, 0, glow.width, glow.height);
      for (const [x, y, c, a] of lit) { gl.globalAlpha = a; gl.fillStyle = c; gl.fillRect((x * C) / Q, (y * C) / Q, C / Q, C / Q); }
      gl.globalAlpha = 1;
      gA.clearRect(0, 0, glowA.width, glowA.height); gA.filter = `blur(${(C * 1.6) / Q}px)`; gA.drawImage(glow, 0, 0); gA.filter = 'none';
      gB.clearRect(0, 0, glowB.width, glowB.height); gB.filter = `blur(${(C * 0.5) / Q}px)`; gB.drawImage(glow, 0, 0); gB.filter = 'none';
      g.globalCompositeOperation = 'lighter';
      g.globalAlpha = 0.6; g.drawImage(glowA, 0, 0, canvas.width, canvas.height);
      g.globalAlpha = 0.4; g.drawImage(glowB, 0, 0, canvas.width, canvas.height);
      g.globalAlpha = 1;
    }
    g.globalCompositeOperation = 'lighter';
    for (const [x, y, c, a] of lit) g.drawImage(sprite(c, a), x * C, y * C);
    g.globalCompositeOperation = 'source-over';

    // 命令行的字（普通字，带一点辉光）
    if (tt >= 0) {
      g.save();
      g.scale(dpr, dpr);
      g.globalAlpha = Math.min(1, tt / 0.15);
      g.textBaseline = 'top'; g.textAlign = 'left';
      g.shadowBlur = 8; g.shadowColor = 'rgba(242,242,242,.35)';
      g.font = `500 ${fs}px ${MONO}`;
      g.fillStyle = ACCENT;
      g.fillText(`XUQIONGSHU${version ? ` v${version}` : ''}`, tx, ty);
      g.fillStyle = DIM;
      g.font = `400 ${fs}px ${CN}`;
      g.fillText('虚穹枢 · 接入中', tx + g.measureText(`XUQIONGSHU${version ? ` v${version}` : ''}`).width * 1.0 + fs * 0.9, ty);
      let cursor = null, typedAll = 0;
      for (let i = 0; i <= Math.min(lineNow, LINES.length - 1); i++) {
        const [cmd, tag] = LINES[i];
        const y = ty + lh * (i + 1.4);
        const local = tt - i * STEP;
        const typed = i < lineNow ? cmd.length : Math.min(cmd.length, Math.floor((local / (STEP * 0.55)) * cmd.length));
        g.font = `500 ${fs}px ${MONO}`;
        g.fillStyle = ACCENT; g.fillText('>', tx, y);
        const x = tx + fs * 1.3;
        g.font = `400 ${fs}px ${/[一-鿿]/.test(cmd) ? CN : MONO}`;
        g.fillStyle = ON; g.fillText(cmd.slice(0, typed), x, y);
        const wCmd = g.measureText(cmd.slice(0, typed)).width;
        typedAll += typed;
        if (typed < cmd.length) { cursor = [x + wCmd + 2, y]; continue; }
        // 跑完：点点点 + [ OK ]
        const okAt = STEP * 0.8;
        g.font = `400 ${fs}px ${MONO}`;
        const okW = g.measureText('[ OK ]').width;
        const tagTxt = tag;
        g.fillStyle = DIM;
        const dotsTo = tx + tw - okW - fs;
        const dotsFrom = x + wCmd + fs * 0.6;
        const tagW = tagTxt ? g.measureText(tagTxt).width : 0;
        const dotsN = Math.max(2, Math.floor((dotsTo - dotsFrom - tagW - fs * 0.6) / (fs * 0.62)));
        const shown = i < lineNow || local >= okAt ? dotsN : Math.floor(dotsN * Math.min(1, (local - STEP * 0.55) / (STEP * 0.25)));
        g.fillText('.'.repeat(Math.max(0, shown)), dotsFrom, y);
        if (tagTxt && (i < lineNow || local >= okAt)) { g.font = `400 ${fs}px ${CN}`; g.fillText(tagTxt, dotsTo - tagW - fs * 0.4, y); g.font = `400 ${fs}px ${MONO}`; }
        if (i < lineNow || local >= okAt) {
          once(`ok${i}`, SND.ok);
          g.fillStyle = GREEN; g.shadowColor = 'rgba(70,198,110,.6)';
          g.fillText('[ OK ]', tx + tw - okW, y);
          g.shadowColor = 'rgba(242,242,242,.35)';
        } else cursor = [dotsFrom + shown * fs * 0.62, y];
      }
      if (typedAll > typedBefore) { typedBefore = typedAll; SND.key(); }
      // 进度百分比（在灯条右边）和最后一行
      g.font = `500 ${fs}px ${MONO}`;
      g.fillStyle = p >= 1 ? GREEN : DIM;
      g.fillText(`${String(Math.round(p * 100)).padStart(3, ' ')}%`, (barCol + BAR + 1.2) * C / dpr, barRow * C / dpr - fs * 0.15);
      if (lineNow >= LINES.length) {
        once('done', SND.done);
        const y = ty + lh * (LINES.length + 3.3);
        g.fillStyle = ACCENT; g.fillText('>', tx, y);
        g.font = `400 ${fs}px ${CN}`;
        g.fillStyle = ON; g.fillText('接入完成，欢迎回来', tx + fs * 1.3, y);
        cursor = [tx + fs * 1.3 + g.measureText('接入完成，欢迎回来').width + 4, y];
      }
      // 方块光标，一闪一闪
      if (cursor && Math.floor(t * 3.2) % 2 === 0) { g.fillStyle = ACCENT; g.shadowColor = 'rgba(212,90,60,.6)'; g.fillRect(cursor[0], cursor[1] + fs * 0.05, fs * 0.55, fs * 1.05); }
      g.restore();
    }
  }
  requestAnimationFrame(frame);
})();
