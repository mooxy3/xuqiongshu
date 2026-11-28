// 她的脸：右栏顶上一块像素屏（80×54 个灯，裁到五官，填满整个窗口），没有脸框；表情全从真实状态来，不另编情绪：
//   情绪（喜怒忧思悲恐惊、羞愧内疚自豪感激孤单无聊的强度）→ 眼形、眉、嘴、脸红、眼泪、冷汗、视线
//   心境 → 嘴角；精力、困意 → 眼皮和眨眼快慢；睡着 → 闭眼、Zz
//   去甲肾上腺素 → 眼睛睁大、瞳孔变小；多巴胺 → 眼里有光；她在说话 → 嘴动；在想事 → 往上看；你在打字 → 看着你写
// 灯分四档：灭、暗（眼皮、阴影、鼻子）、中（眼白、嘴里、泪痕）、亮（睫毛线、瞳孔、眉、嘴线）；再加三种点缀色。
// 脸是日漫画法（大眼珠、深瞳孔、高光、粗上睫毛、细眉、小嘴）；屏幕是黑底白灯的拟像素屏：
// 每个灯是红绿蓝三根竖条，亮的灯会晕开，整屏有扫描线和暗角；
// 只在真发生了什么（想起、出错、醒来）时整屏闪一下、错一下位，平时不乱闪。
// 只读页面上已经有的数据；不往服务器写，也不影响她。
const R = 2; // 每个“格”拆成 R×R 个灯：五官的位置还按 40×27 的格来定，线条、弧度按细灯画
const W = 40 * R, H = 27 * R, CELL = 8;
const OX = 4, OY = 1; // 五官按 48×28 的格定位，裁掉四周空着的
const OFF = 0, DIM = 1, MID = 2, ON = 3;

export function createFace(canvas, wordEl, whyEl) {
  canvas.width = W * CELL;
  canvas.height = H * CELL;
  const g = canvas.getContext('2d');
  const reduce = matchMedia('(prefers-reduced-motion: reduce)');

  // 现在的数据（真实的）
  const data = { emo: {}, mood: 0, energy: 1, sleepy: 0, chem: { da: 0.5, ne: 0.5, ach: 0.5, ht: 0.5 }, asleep: false, talking: false, busy: '', listening: false };
  // 画面参数：往目标慢慢靠
  const cur = { open: 1, wide: 0, brow: 0, browY: 0, browTilt: 0, smile: 0, mouthO: 0, side: 0, blush: 0, tear: 0, sweat: 0, lookX: 0, lookY: 0, joy: 0, shade: 0, anger: 0 };
  let blinkUntil = 0, nextBlink = performance.now() + 2500;
  let wanderX = 0, wanderY = 0, nextWander = 0;
  let flash = null; // { color, until }
  let colors = null; let colorsAt = 0;

  const e = (k) => data.emo[k] || 0;
  const clamp = (x, a = -1, b = 1) => Math.max(a, Math.min(b, x));

  function target(now) {
    const joy = clamp(e('喜') + e('自豪') * 0.8 + e('感激') * 0.7, 0, 1);
    const sad = clamp(e('悲') + e('忧') * 0.8 + e('孤单') * 0.7 + e('内疚') * 0.6, 0, 1);
    const anger = e('怒'), fear = e('恐'), surprise = e('惊'), think = e('思'), bored = e('无聊'), shame = e('羞愧');
    const ne = data.chem.ne ?? 0.5;
    const t = {};
    t.wide = clamp(surprise * 1.2 + fear * 0.9 + Math.max(0, ne - 0.5) * 1.4, 0, 1);
    // 眼皮：困、没精神、无聊 → 耷下来；吃惊、害怕 → 睁大；生气 → 眯一点
    t.open = data.asleep ? 0 : clamp(1 - data.sleepy * 0.55 - Math.max(0, 0.4 - data.energy) * 0.8 - bored * 0.45 - anger * 0.25 + t.wide * 0.3, 0.2, 1);
    // 高兴到一定程度，眼睛弯成 ^^
    t.joy = data.asleep ? 0 : clamp((joy - 0.45) * 2.2, 0, 1);
    // 眉：难过、害怕、羞愧 → 里头挑起（正）；生气 → 里头压下（负）；想事 → 一边挑起
    t.brow = clamp(sad + fear * 0.8 + shame * 0.7 - anger * 1.5);
    t.browY = clamp(surprise + fear * 0.4, 0, 1);
    t.browTilt = clamp(think * 1.4, 0, 1);
    t.anger = clamp(anger * 1.3, 0, 1);
    // 嘴：心境打底，情绪往两边拉；想事、自豪时嘴歪向一边
    t.smile = clamp(data.mood * 0.8 + joy * 0.9 - sad * 0.9 - anger * 0.5 - bored * 0.25);
    t.mouthO = data.talking ? 0 : clamp(surprise * 1.1 + fear * 0.45, 0, 1);
    t.side = clamp(think * 1.2 + e('自豪') * 0.8 + bored * 0.6, 0, 1);
    t.blush = clamp(shame * 1.2 + e('感激') * 0.6 + e('自豪') * 0.3, 0, 1);
    t.tear = data.asleep ? 0 : Math.max(0, e('悲') - 0.35) * 1.6;
    // 冷汗：害怕、发愁得厉害时额角一滴
    t.sweat = data.asleep ? 0 : clamp((fear + e('忧') * 0.7 - 0.45) * 2, 0, 1);
    // 阴影：难过、孤单、困的时候眼下发暗
    t.shade = clamp(sad * 0.9 + data.sleepy * 0.6 + e('孤单') * 0.5, 0, 1);
    // 看哪：你在打字 → 往下看你写；她在想事 → 往上看；孤单、内疚 → 往下；不然偶尔瞟一下
    if (now > nextWander) {
      nextWander = now + 1800 + Math.random() * 3200;
      const big = Math.random() < 0.35;
      wanderX = big ? (Math.random() < 0.5 ? -1 : 1) : 0;
      wanderY = big && Math.random() < 0.3 ? -1 : 0;
    }
    if (data.asleep) { t.lookX = 0; t.lookY = 0; }
    else if (data.listening) { t.lookX = -0.6; t.lookY = 1; }
    else if (data.busy) { t.lookX = 1; t.lookY = -1; }
    else if (data.talking) { t.lookX = 0; t.lookY = 0; }
    else if (e('孤单') > 0.4 || e('内疚') > 0.4 || shame > 0.5) { t.lookX = -0.7; t.lookY = 1; }
    else if (bored > 0.4) { t.lookX = 1; t.lookY = 0; }
    else { t.lookX = wanderX; t.lookY = wanderY + (think > 0.4 ? -1 : 0); }
    return t;
  }

  function readColors() {
    const cs = getComputedStyle(document.documentElement);
    const v = (n, d) => cs.getPropertyValue(n).trim() || d;
    colors = {
      bg: v('--face-bg', '#050505'),
      levels: [v('--face-off', '#141414'), v('--face-dim', '#3c3c3c'), v('--face-mid', '#8e8e8e'), v('--face-on', '#f2f2f2')],
      red: v('--face-hot', '#ff5c8a'), amber: v('--face-warn', '#ffc857'), pass: v('--face-ok', '#5cffa3'),
      glint: '#ffffff',
    };
  }

  // "#rrggbb" / "#rgb" / "rgb(…)" → [r, g, b]；认不出就当灰
  const rgbCache = new Map();
  function rgb(color) {
    if (rgbCache.has(color)) return rgbCache.get(color);
    let out = [128, 128, 128];
    const s = String(color).trim();
    let m = /^#([0-9a-f]{6})$/i.exec(s);
    if (m) out = [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16));
    else if ((m = /^#([0-9a-f]{3})$/i.exec(s))) out = [...m[1]].map((h) => parseInt(h + h, 16));
    else if ((m = /^rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)/i.exec(s))) out = [+m[1], +m[2], +m[3]];
    rgbCache.set(color, out);
    return out;
  }

  // 屏幕质感：扫描线（每三行一道暗线）和四角暗下去，画一次反复用
  let overlay = null;
  function screenOverlay() {
    if (overlay) return overlay;
    overlay = document.createElement('canvas');
    overlay.width = canvas.width; overlay.height = canvas.height;
    const o = overlay.getContext('2d');
    o.fillStyle = 'rgba(0,0,0,.28)';
    for (let y = 0; y < overlay.height; y += 3) o.fillRect(0, y, overlay.width, 1);
    const r = Math.hypot(overlay.width, overlay.height) / 2;
    const vg = o.createRadialGradient(overlay.width / 2, overlay.height / 2, r * 0.45, overlay.width / 2, overlay.height / 2, r);
    vg.addColorStop(0, 'rgba(0,0,0,0)');
    vg.addColorStop(1, 'rgba(0,0,0,.55)');
    o.fillStyle = vg;
    o.fillRect(0, 0, overlay.width, overlay.height);
    return overlay;
  }

  // 画好就不变的东西各画一次：灭着的灯整屏（底），亮灯的整色层（拿来晕光）
  let base = null, baseKey = '';
  let glowLayer = null;
  const GAP = 2, S = CELL - GAP, O = GAP / 2;
  const STRIPE = S / 3;
  const GLOW = [0, 0.12, 0.3, 1]; // 各档晕光的浓淡
  // 一个灯 = 红绿蓝三根竖条，每根的亮度取这个颜色的那一分量；lit 时底下先垫一层淡淡的整色，条子提亮一点
  function subpixels(c, x, y, color, alpha, under = 0) {
    const [r, gg, b] = rgb(color).map((v) => Math.min(255, Math.round(v * (under ? 1.6 : 1))));
    const x0 = x * CELL + O, y0 = y * CELL + O;
    if (under) { c.globalAlpha = under; c.fillStyle = color; c.fillRect(x0, y0, S, S); }
    c.globalAlpha = alpha;
    c.fillStyle = 'rgb(' + r + ',0,0)'; c.fillRect(x0, y0, STRIPE - 0.5, S);
    c.fillStyle = 'rgb(0,' + gg + ',0)'; c.fillRect(x0 + STRIPE, y0, STRIPE - 0.5, S);
    c.fillStyle = 'rgb(0,0,' + b + ')'; c.fillRect(x0 + STRIPE * 2, y0, STRIPE - 0.5, S);
    c.globalAlpha = 1;
  }
  function offscreen() { const c = document.createElement('canvas'); c.width = canvas.width; c.height = canvas.height; return c; }
  function baseScreen() {
    const key = colors.bg + colors.levels[OFF];
    if (base && baseKey === key) return base;
    base = base || offscreen(); baseKey = key;
    const b = base.getContext('2d');
    b.globalCompositeOperation = 'source-over';
    b.fillStyle = colors.bg; b.fillRect(0, 0, base.width, base.height);
    b.globalCompositeOperation = 'lighter';
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) subpixels(b, x, y, colors.levels[OFF], 1);
    b.globalCompositeOperation = 'source-over';
    return base;
  }

  function draw(now) {
    if (!colors || now - colorsAt > 1500) { readColors(); colorsAt = now; }
    const px = new Map(); // "x,y"（细灯）→ 档位（数字）或颜色（字符串）
    // 坐标都按“格”给（可以带小数），落到最近的细灯上
    const put = (x, y, c = ON) => {
      x = Math.round((x - OX) * R); y = Math.round((y - OY) * R);
      if (x < 0 || x >= W || y < 0 || y >= H) return;
      const k = x + ',' + y;
      const old = px.get(k);
      if (typeof c === 'number' && typeof old === 'number' && old > c) return; // 亮的盖住暗的
      if (typeof c === 'number' && typeof old === 'string') return; // 点缀色（高光、红、黄）不被灰盖掉
      px.set(k, c);
    };
    const STEP = 1 / R;
    // 一条横着走的线：y = fy(x)，相邻两点断开时竖着补上，线就是连着的；th 是粗细（细灯数）
    const curve = (x0, x1, fy, c = ON, th = () => 1) => {
      let prev = null;
      for (let x = x0; x <= x1 + 1e-6; x += STEP) {
        const y = fy(x), t = th(x);
        for (let k = 0; k < t; k++) put(x, y + k * STEP, c);
        if (prev !== null) {
          const a = Math.round(prev * R), b = Math.round(y * R);
          for (let yy = Math.min(a, b) + 1; yy < Math.max(a, b); yy++) put(x, yy / R, c);
        }
        prev = y;
      }
    };
    const line = (x0, x1, y, c) => { for (let x = x0; x <= x1 + 1e-6; x += STEP) put(x, y, c); };

    // 眨眼：困了眨得慢、眨得久；去甲肾上腺素高时眨得少
    if (!data.asleep && !reduce.matches && now > nextBlink) {
      blinkUntil = now + 110 + data.sleepy * 200;
      nextBlink = now + (2200 + Math.random() * 3800) * (1 + Math.max(0, (data.chem.ne ?? 0.5) - 0.5) * 2);
    }
    const blinking = now < blinkUntil;
    const open = blinking ? 0 : cur.open;

    const yMid = 13; // 眼睛的中线
    const A = 3.4; // 眼睛半宽（格）
    const bowl = (x, cx, half) => Math.max(0, 1 - ((x - cx) / half) ** 2); // 中间 1、两头 0
    for (const [cx, side] of [[16, -1], [31, 1]]) {
      const outer = side; // 左眼外侧在左边
      // 眼下的阴影：两道弧
      if (cur.shade > 0.25) {
        curve(cx - 2.5, cx + 2.5, (x) => yMid + 4 + bowl(x, cx, 2.5) * 0.4, cur.shade > 0.6 ? MID : DIM);
        if (cur.shade > 0.6) curve(cx - 1.5, cx + 1.5, (x) => yMid + 5 + bowl(x, cx, 1.5) * 0.3, DIM);
      }
      if (cur.joy > 0.5 && !blinking) {
        // ^^：弯弯的眼（中间粗两头细），下面一道暗灰是鼓起来的笑肌
        curve(cx - A, cx + A, (x) => yMid + 1.5 - bowl(x, cx, A) * 2.2, ON, (x) => (Math.abs(x - cx) < A * 0.6 ? 3 : 2));
        curve(cx - 1.8, cx + 1.8, (x) => yMid + 3.2 - bowl(x, cx, 1.8) * 0.3, DIM);
      } else if (open < 0.12) {
        // 闭着：一道粗弧，睡着时往下弯（︶）、眨眼时往上（︵）；外眼角带一根睫毛
        const dir = data.asleep ? 1 : -0.6;
        curve(cx - A, cx + A, (x) => yMid + 1.8 + bowl(x, cx, A) * dir, ON, (x) => (Math.abs(x - cx) < A * 0.6 ? 3 : 2));
        put(cx + outer * (A + 0.5), yMid + (data.asleep ? 1.8 : 2.3), ON);
        put(cx + outer * (A + 1), yMid + (data.asleep ? 2.3 : 2.8), MID);
      } else {
        // 日漫的眼：上沿平一些、下沿圆；眼白暗灰；大眼珠占大半个眼：
        //   上半被睫毛压着发暗，中间中灰，下沿一道亮的反光，正中一个深的瞳孔，左上一块白高光、右下一点小高光
        const b = 1.3 + open * 1.9 + cur.wide * 0.8; // 半高（格）
        const ey = yMid + 2.4 - b; // 底边大致不动，睁大往上长
        const topAt = (x) => ey - b * Math.max(0, 1 - Math.abs((x - cx) / A) ** 2.4) ** 0.45;
        const botAt = (x) => ey + b * Math.sqrt(Math.max(0, 1 - ((x - cx) / A) ** 2));
        const lidY = ey - b + (1 - open) * 2 * b * 0.55;
        const small = cur.wide > 0.6; // 吓到了：眼珠、瞳孔缩小
        const rx = small ? 1.2 : 2.1, ry = small ? 1.5 : 2.6;
        const ix = cx + clamp(cur.lookX, -1, 1) * (small ? 1.5 : 1.0);
        const iy = ey + 0.4 + cur.lookY * 0.6;
        for (let y = ey - b; y <= ey + b + 1e-6; y += STEP) for (let x = cx - A; x <= cx + A + 1e-6; x += STEP) {
          if (y < topAt(x) || y > botAt(x) || y < lidY) continue;
          const nx = (x - ix) / rx, ny = (y - iy) / ry, d = nx * nx + ny * ny;
          if (d > 1) { put(x, y, MID); continue; } // 眼白
          const pd = ((x - ix) / (rx * 0.42)) ** 2 + ((y - iy - 0.2) / (ry * 0.45)) ** 2;
          if (pd <= 1) put(x, y, OFF); // 瞳孔：全黑
          else if (d > 0.62 && ny > 0.3) put(x, y, ON); // 下沿一弯亮的反光
          else if (ny > 0.05) put(x, y, d > 0.35 ? MID : DIM); // 下半透亮一些
          else put(x, y, DIM); // 上半被睫毛压暗
        }
        // 高光：白的，被眼皮挡住就不画；多巴胺高时多一点
        const glint = (x, y) => { if (y >= lidY && y >= topAt(x)) put(x, y, colors.glint); };
        const gx = ix - rx * 0.45, gy = iy - ry * 0.4;
        glint(gx, gy);
        if (!small) { glint(gx + 0.5, gy); glint(gx, gy + 0.5); glint(gx + 0.5, gy + 0.5); }
        glint(ix + rx * 0.45, iy + ry * 0.35);
        if ((data.chem.da ?? 0.5) > 0.6 && !small) glint(ix + rx * 0.5, iy - ry * 0.1);
        // 上睫毛：粗，沿眼眶上沿（眼皮下来了就沿眼皮），外眼角拖出一截尾巴往下翘，再挑起一根
        const lash = (x) => Math.max(topAt(x), lidY) - STEP;
        curve(cx - A + 0.2, cx + A - 0.2, lash, ON, (x) => (Math.abs(x - cx) < A * 0.75 ? 3 : 2));
        const c0 = lash(cx + outer * (A - 0.4));
        for (let i = 0; i <= 3; i++) { const t = i / 3; put(cx + outer * (A - 0.2 + t * 1.3), c0 + t * t * 0.8, ON); put(cx + outer * (A - 0.2 + t * 1.3), c0 + STEP + t * t * 0.8, i < 3 ? ON : MID); }
        put(cx + outer * (A + 0.2), c0 - STEP, ON); put(cx + outer * (A + 0.6), c0 - 1, ON);
        put(cx - outer * (A - 0.1), lash(cx - outer * (A - 0.4)) + 0.5, MID); // 内眼角
        // 下睫毛：只在外侧一半，细，暗；外眼角一小撇亮的
        curve(Math.min(cx, cx + outer * A * 0.85), Math.max(cx, cx + outer * A * 0.85), (x) => botAt(x) + STEP, MID);
        put(cx + outer * (A * 0.9), botAt(cx + outer * A * 0.85) + STEP, ON);
      }
      // 眉：细、高、短一点；内侧按 brow 上下挪；想事时右眉单独挑起；生气时里头加粗、往里压
      const inner = -side;
      const raise = cur.browY * 2 + (side > 0 ? cur.browTilt * 2 : 0);
      const fIn = (x) => ((x - cx) * inner + 3) / 6; // 0 外头 → 1 里头
      const browY = (x) => {
        const droop = cur.brow > -0.3 ? Math.max(0, Math.abs(x - cx) - 2) * 0.5 : 0; // 眉梢往下收
        return 6.2 - raise - cur.brow * (fIn(x) - 0.5) * 3.2 - bowl(x, cx, 3) * 0.5 + droop;
      };
      curve(cx - 3, cx + 3, browY, ON, (x) => (cur.anger > 0.4 && fIn(x) > 0.4 ? 2 : 1));
    }
    // 生气：眉心两道皱纹（往里收的 ︶ 形）
    if (cur.anger > 0.55) {
      put(23, 7, DIM); put(23, 7.5, DIM); put(23.5, 8, DIM);
      put(24.5, 7, DIM); put(24.5, 7.5, DIM); put(24, 8, DIM);
    }
    // 鼻子：日漫只点一下：一小撇暗灰
    put(24, 18, DIM); put(23.5, 18.5, DIM);
    // 生气：额角一个“井”字形的青筋记号（红）
    if (cur.anger > 0.6) {
      const ax = 9.5, ay = 4.5;
      for (const [sx, sy] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
        const kx = ax + sx * 0.5, ky = ay + sy * 0.5;
        put(kx, ky, colors.red); put(kx + sx * 0.5, ky, colors.red); put(kx + sx, ky, colors.red);
        put(kx, ky + sy * 0.5, colors.red); put(kx, ky + sy, colors.red);
      }
    }
    // 脸红：几道斜线，红；外面一道暗灰
    if (cur.blush > 0.15) for (const bx of [10, 35]) {
      const n = cur.blush > 0.7 ? 4 : cur.blush > 0.4 ? 3 : 2;
      for (let i = 0; i < n; i++) { const x = bx + i * 1.5; put(x, 19, colors.red); put(x + 0.5, 18.5, colors.red); put(x + 1, 18, colors.red); }
      curve(bx - 0.5, bx + n * 1.5 + 0.5, (x) => 20 - bowl(x, bx + n * 0.75, n * 0.75 + 1) * 0.3, DIM);
    }
    // 眼泪：从左眼外角往下流，一道中灰，末端亮的一滴（上尖下圆）
    if (cur.tear > 0.1) {
      const n = 2 + cur.tear * 5;
      for (let i = 0; i <= n * R; i++) { const y = 15.5 + i / R; put(13 - Math.max(0, y - 18) * 0.15, y, MID); }
      const dy = 15.5 + n + 0.5, dx = 13 - Math.max(0, dy - 18) * 0.15;
      put(dx, dy, ON); put(dx - 0.5, dy + 0.5, ON); put(dx, dy + 0.5, ON); put(dx + 0.5, dy + 0.5, ON);
      put(dx - 0.5, dy + 1, ON); put(dx, dy + 1, colors.glint); put(dx + 0.5, dy + 1, ON); put(dx, dy + 1.5, ON);
    }
    // 冷汗：右额角一滴（上尖下圆，带一点高光）
    if (cur.sweat > 0.2) {
      put(40, 3.5, MID); put(40, 4, MID); put(40, 4.5, MID);
      put(39.5, 5, ON); put(40, 5, ON); put(40.5, 5, ON);
      put(39, 5.5, ON); put(39.5, 5.5, colors.glint); put(40, 5.5, ON); put(40.5, 5.5, ON); put(41, 5.5, ON);
      put(39, 6, ON); put(39.5, 6, ON); put(40, 6, ON); put(40.5, 6, ON); put(41, 6, ON);
      put(39.5, 6.5, ON); put(40, 6.5, ON); put(40.5, 6.5, ON);
    }
    // 嘴：日漫的小嘴
    const my = 23.5, mx = 23.75;
    const shift = cur.side * 2; // 嘴歪向一边
    // 张开的小嘴：上沿 yTop，下沿往下鼓 depth；轮廓亮，嘴里暗灰
    const openMouth = (half, yTop, depth, flatTop = true) => {
      const lo = (x) => yTop + depth * Math.sqrt(bowl(x, mx + shift, half));
      const up = (x) => (flatTop ? yTop : yTop - depth * 0.35 * Math.sqrt(bowl(x, mx + shift, half)));
      for (let x = mx + shift - half; x <= mx + shift + half + 1e-6; x += STEP) for (let y = up(x) + STEP; y < lo(x); y += STEP) put(x, y, DIM);
      curve(mx + shift - half, mx + shift + half, up, ON);
      curve(mx + shift - half, mx + shift + half, lo, ON);
    };
    if (data.talking && !reduce.matches) {
      // 说话：小嘴一张一合
      const k = (Math.sin(now / 90) + Math.sin(now / 53)) * 0.75 + 1.5; // 0..3，连续
      const depth = Math.max(0, k - 0.6) * 0.45;
      if (depth < 0.4) curve(mx - 1.3, mx + 1.3, () => my, ON);
      else openMouth(1.3 + Math.max(0, cur.smile) * 0.3, my - 0.2, depth, cur.smile > 0.2);
    } else if (cur.mouthO > 0.35) {
      // 吃惊、害怕：一个小小的 o，越吃惊越圆
      const d = cur.mouthO > 0.7 ? 1.3 : 0.9;
      openMouth(cur.mouthO > 0.7 ? 0.9 : 1.1, my - d * 0.3, d, false);
    } else if (cur.smile > 0.45 && cur.joy > 0.3) {
      // 很开心：张开笑（上沿平、下沿圆），嘴里靠下一点舌头
      openMouth(1.8, my - 0.5, 1.2 + cur.smile * 0.4);
      put(mx + shift - 0.25, my + 0.6, MID); put(mx + shift + 0.25, my + 0.6, MID);
    } else {
      // 一小条线，两头按 smile 往上（笑）或往下（难过，成“へ”）弯；歪嘴时一边高一边低
      const half = cur.anger > 0.5 ? 1.4 : 1.9;
      const bend = cur.smile * 1.4;
      const tilt = cur.side > 0.3 ? -cur.side * 1.2 : 0;
      const mouthY = (x) => { const d = (x - mx - shift) / half; return my - bend * d * d + d * tilt; };
      curve(mx - half + shift, mx + half + shift, mouthY, ON);
      const xl = mx - half + shift, xr = mx + half + shift;
      if (cur.smile > 0.3) { put(xl - 0.5, mouthY(xl) - 0.5, MID); put(xr + 0.5, mouthY(xr) - 0.5, MID); } // 嘴角翘
      else if (cur.smile < -0.4) { put(xl - 0.5, mouthY(xl) + 0.5, MID); put(xr + 0.5, mouthY(xr) + 0.5, MID); }
    }
    // 睡着：Zz 慢慢往上飘（细线写的 Z）
    if (data.asleep) {
      const t = reduce.matches ? 0 : (now / 1400) % 1;
      [[36, 11, 3], [39, 6, 4]].forEach(([zx, zy, s], i) => {
        const yy = zy - ((t + i * 0.5) % 1) * 3;
        const e = s - 0.5;
        line(zx, zx + e, yy, colors.amber);
        line(zx, zx + e, yy + e, colors.amber);
        for (let k = STEP; k < e; k += STEP) put(zx + e - k, yy + k, colors.amber);
      });
    }
    // 在想事：右上角三个点一个个亮，没亮的是暗灰
    if (data.busy && !data.asleep) {
      const k = reduce.matches ? 3 : 1 + Math.floor(now / 400) % 3;
      for (let i = 0; i < 3; i++) for (const [ox, oy] of [[0, 0], [0.5, 0], [0, 0.5], [0.5, 0.5]]) put(36 + i * 3 + ox, 3 + oy, i < k ? colors.amber : DIM);
    }

    // 画：灭的灯是缓存好的底；亮的灯先整体晕开一层光，再一个个画成红绿蓝三根竖条
    g.globalCompositeOperation = 'source-over';
    g.drawImage(baseScreen(), 0, 0);
    const lit = [];
    for (const [k, c] of px) { if (c === OFF) continue; const [x, y] = k.split(',').map(Number); lit.push([x, y, typeof c === 'number' ? colors.levels[c] : c, typeof c === 'number' ? GLOW[c] : 1]); }
    if ('filter' in g) {
      glowLayer = glowLayer || offscreen();
      const l = glowLayer.getContext('2d');
      l.clearRect(0, 0, glowLayer.width, glowLayer.height);
      // 只有亮线和点缀色晕得开；眼白、阴影这些中暗的灯只晕一点，不然五官糊成一团
      for (const [x, y, color, glow] of lit) { l.globalAlpha = glow; l.fillStyle = color; l.fillRect(x * CELL, y * CELL, CELL, CELL); }
      l.globalAlpha = 1;
      g.globalCompositeOperation = 'lighter';
      g.filter = 'blur(' + CELL * 1.4 + 'px)'; g.globalAlpha = 0.75; g.drawImage(glowLayer, 0, 0);
      g.filter = 'blur(' + CELL * 0.4 + 'px)'; g.globalAlpha = 0.45; g.drawImage(glowLayer, 0, 0);
      g.filter = 'none'; g.globalAlpha = 1;
    }
    g.globalCompositeOperation = 'lighter';
    for (const [x, y, color] of lit) subpixels(g, x, y, color, 1, 0.25);
    g.globalCompositeOperation = 'source-over';
    // 真发生了什么：边框闪一下，同时几条横带错开几格（画面“故障”一下）
    if (flash && now < flash.until) {
      const left = (flash.until - now) / 600;
      if (!reduce.matches && left > 0.4) {
        for (let i = 0; i < 3; i++) {
          const y0 = Math.floor(Math.random() * H) * CELL, h = CELL * (2 + Math.floor(Math.random() * 5));
          const dx = (Math.random() < 0.5 ? -1 : 1) * CELL * (1 + Math.floor(Math.random() * 4));
          g.drawImage(canvas, 0, y0, canvas.width, h, dx, y0, canvas.width, h);
        }
      }
      g.globalAlpha = left;
      g.strokeStyle = flash.color;
      g.shadowColor = flash.color;
      g.shadowBlur = CELL * 1.5;
      g.lineWidth = 4;
      g.strokeRect(2, 2, canvas.width - 4, canvas.height - 4);
      g.shadowBlur = 0;
      g.globalAlpha = 1;
    }
    g.drawImage(screenOverlay(), 0, 0);
  }

  let last = 0;
  function tick(now) {
    requestAnimationFrame(tick);
    if (document.hidden || !canvas.isConnected || canvas.offsetParent === null) return;
    if (now - last < 50) return; // 20 帧就够
    const dt = Math.min(0.2, (now - last) / 1000);
    last = now;
    const t = target(now);
    const k = reduce.matches ? 1 : 1 - Math.exp(-dt * 5);
    for (const key of Object.keys(t)) cur[key] += (t[key] - cur[key]) * (key === 'lookX' || key === 'lookY' ? Math.min(1, k * 2.5) : k);
    draw(now);
  }
  requestAnimationFrame(tick);

  function describe() {
    const list = Object.entries(data.emo).sort((a, b) => b[1] - a[1]);
    const top = list[0] && list[0][1] >= 0.3 ? list[0] : null;
    let word;
    if (data.asleep) word = '睡着了';
    else if (data.talking) word = '在说话';
    else if (top) word = top[0];
    else if (data.sleepy > 0.7) word = '困了';
    else word = data.mood > 0.25 ? '心情不错' : data.mood < -0.25 ? '有点低落' : '平静';
    const bits = [];
    if (top) bits.push(`${top[0]} ${top[1].toFixed(2)}`);
    bits.push(`心境 ${data.mood >= 0 ? '+' : ''}${data.mood.toFixed(2)}`);
    bits.push(`困意 ${data.sleepy.toFixed(2)}`);
    if (wordEl) wordEl.textContent = word;
    if (whyEl) whyEl.textContent = bits.join(' · ');
    canvas.title = `她的脸：${word}（${bits.join(' · ')}）`;
    canvas.setAttribute('aria-label', `她的表情：${word}`);
  }
  describe();

  return {
    setPsyche(p) {
      if (!p) return;
      data.emo = Object.fromEntries((p.emotions || []).map(({ name, value }) => [name, Number(value) || 0]));
      data.mood = Number(p.mood) || 0;
      if (p.body) { data.energy = p.body.energy ?? data.energy; data.sleepy = p.body.sleepiness ?? data.sleepy; }
      if (p.chem) data.chem = { ...data.chem, ...p.chem };
      describe();
    },
    setAsleep(v) { data.asleep = !!v; describe(); },
    setTalking(v) { data.talking = !!v; describe(); },
    setBusy(text) { data.busy = text || ''; },
    setListening(v) { data.listening = !!v; },
    /** 真发生了什么时灯屏的边闪一下：recall 橘黄、error 红、wake 绿 */
    flash(kind) {
      if (!colors) readColors();
      flash = { color: kind === 'error' ? colors.red : kind === 'wake' ? colors.pass : colors.amber, until: performance.now() + 600 };
    },
  };
}
