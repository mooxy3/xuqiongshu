// 她的脸：右栏顶上一块像素屏（40×27 个灯，裁到五官，填满整个窗口），没有脸框；表情全从真实状态来，不另编情绪：
//   情绪（喜怒忧思悲恐惊、羞愧内疚自豪感激孤单无聊的强度）→ 眼形、眉、嘴、脸红、眼泪、冷汗、视线
//   心境 → 嘴角；精力、困意 → 眼皮和眨眼快慢；睡着 → 闭眼、Zz
//   去甲肾上腺素 → 眼睛睁大、瞳孔变小；多巴胺 → 眼里有光；她在说话 → 嘴动；在想事 → 往上看；你在打字 → 看着你写
// 灯分四档：灭、暗灰（眼皮、阴影、鼻子）、中灰（眼白、嘴里、泪痕）、亮（睫毛线、瞳孔、眉、嘴线）；再加三种点缀色。
// 只读页面上已经有的数据；不往服务器写，也不影响她。
const W = 40, H = 27, CELL = 7;
const OX = 4, OY = 1; // 五官按 48×28 的位置画，裁掉四周空着的灯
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
      bg: v('--face-bg', '#0b0b0b'),
      levels: [v('--face-off', '#1b1b1b'), v('--face-dim', '#333'), v('--face-mid', '#6e6e6e'), v('--face-on', '#f4f4f4')],
      red: v('--red-hi', '#ff5543'), amber: v('--amber', '#f29a1a'), pass: v('--pass', '#46c66e'),
    };
  }

  function draw(now) {
    if (!colors || now - colorsAt > 1500) { readColors(); colorsAt = now; }
    const px = new Map(); // "x,y" → 档位（数字）或颜色（字符串）
    const put = (x, y, c = ON) => {
      x = Math.round(x) - OX; y = Math.round(y) - OY;
      if (x < 0 || x >= W || y < 0 || y >= H) return;
      const k = `${x},${y}`;
      const old = px.get(k);
      if (typeof c === 'number' && typeof old === 'number' && old > c) return; // 亮的盖住暗的
      px.set(k, c);
    };
    const rect = (x0, y0, w, h, c) => { for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) put(x, y, c); };
    const line = (x0, x1, y, c) => { for (let x = x0; x <= x1; x++) put(x, y, c); };

    // 眨眼：困了眨得慢、眨得久；去甲肾上腺素高时眨得少
    if (!data.asleep && !reduce.matches && now > nextBlink) {
      blinkUntil = now + 110 + data.sleepy * 200;
      nextBlink = now + (2200 + Math.random() * 3800) * (1 + Math.max(0, (data.chem.ne ?? 0.5) - 0.5) * 2);
    }
    const blinking = now < blinkUntil;
    const open = blinking ? 0 : cur.open;
    const lookX = Math.round(cur.lookX * 1.5), lookY = Math.round(cur.lookY);

    const yMid = 13; // 眼睛的中线
    for (const [cx, side] of [[16, -1], [31, 1]]) {
      const outer = side; // 左眼外侧在左边
      // 眼下的阴影：两档
      if (cur.shade > 0.25) {
        line(cx - 2, cx + 2, yMid + 3, cur.shade > 0.6 ? MID : DIM);
        if (cur.shade > 0.6) line(cx - 1, cx + 1, yMid + 4, DIM);
      }
      if (cur.joy > 0.5 && !blinking) {
        // ^^：弯弯的眼，下面一道暗灰是鼓起来的笑肌
        put(cx - 3, yMid + 1); put(cx - 2, yMid); put(cx - 1, yMid - 1); put(cx, yMid - 1); put(cx + 1, yMid - 1); put(cx + 2, yMid); put(cx + 3, yMid + 1);
        line(cx - 2, cx + 2, yMid + 1, MID);
        line(cx - 1, cx + 1, yMid + 3, DIM);
      } else if (open < 0.12) {
        // 闭着：一道弧，睡着时往下弯；外眼角一根睫毛
        for (let x = cx - 3; x <= cx + 3; x++) {
          const edge = Math.abs(x - cx) === 3;
          put(x, yMid + 1 + (data.asleep ? (edge ? 0 : 1) : (edge ? 1 : 0)));
        }
        put(cx + outer * 4, yMid + (data.asleep ? 0 : 1), MID);
      } else {
        // 眼睛是个扁圆：眼白中灰，上眼线和外眼角的睫毛亮，下眼线暗灰；眼皮盖下来的部分暗灰
        const h = Math.max(2, Math.round(2 + open * 3 + cur.wide * 1.5));
        const bottom = yMid + 1;
        const top = bottom - h + 1;
        for (let y = top; y <= bottom; y++) {
          const edge = h >= 3 && (y === top || y === bottom);
          line(edge ? cx - 2 : cx - 3, edge ? cx + 2 : cx + 3, y, MID);
        }
        const lid = Math.round((1 - open) * h * 0.6);
        for (let y = top; y < top + lid; y++) line(y === top && h >= 3 ? cx - 2 : cx - 3, y === top && h >= 3 ? cx + 2 : cx + 3, y, DIM);
        const lash = top + lid - 1; // 上眼线跟着眼皮走
        line(cx - 2, cx + 2, lash, ON);
        put(cx + outer * 3, lash, ON);
        put(cx + outer * 4, lash - 1, ON); // 外眼角翘起的睫毛
        line(cx - 1, cx + 1, bottom + 1, DIM); // 下眼线
        // 瞳孔：3×3，看哪儿往哪儿挪，被眼皮挡住的不画
        const small = cur.wide > 0.6; // 吓到了：瞳孔缩小
        const ix = cx + clamp(lookX, -1, 1) * (small ? 2 : 1);
        const iy = Math.min(bottom - (small ? 1 : 1), Math.max(top + lid + 1, yMid - 1 + lookY));
        if (small) { put(ix, iy); put(ix, iy - 1); }
        else {
          for (let y = iy - 1; y <= iy + 1; y++) if (y >= top + lid && y <= bottom) line(ix - 1, ix + 1, y, ON);
          // 眼里一点光：多巴胺高时更大
          const da = data.chem.da ?? 0.5;
          if (iy - 1 >= top + lid) put(ix - 1, iy - 1, MID);
          if (da > 0.6 && iy >= top + lid) put(ix, iy, MID);
        }
      }
      // 眉：内侧（靠鼻子那头）按 brow 上下挪；想事时右眉单独挑起；生气时眉更粗、往里压
      const inner = -side;
      const raise = Math.round(cur.browY * 2) + (side > 0 ? Math.round(cur.browTilt * 2) : 0);
      for (let i = -3; i <= 3; i++) {
        const f = (i * inner + 3) / 6; // 0 外头 → 1 里头
        const y = 6 - raise - Math.round(cur.brow * (f - 0.5) * 3.2) + (Math.abs(i) === 3 && cur.brow > -0.3 ? 1 : 0);
        put(cx + i, y);
        if (cur.anger > 0.4 && f > 0.3) put(cx + i, y + 1, MID);
      }
    }
    // 生气：眉心两道皱纹
    if (cur.anger > 0.55) { put(23, 7, DIM); put(24, 7, DIM); put(23, 8, DIM); put(24, 8, DIM); }
    // 鼻子：两点暗灰，只做分割
    put(23, 18, DIM); put(24, 18, DIM); put(22, 19, DIM);
    // 脸红：三道斜线，红；外面一圈暗灰
    if (cur.blush > 0.15) for (const bx of [10, 35]) {
      const n = cur.blush > 0.7 ? 3 : cur.blush > 0.4 ? 2 : 1;
      for (let i = 0; i < n; i++) { put(bx + i * 2, 19, colors.red); put(bx + i * 2 + 1, 18, colors.red); }
      line(bx - 1, bx + n * 2, 20, DIM);
    }
    // 眼泪：从左眼角往下，亮的一滴，上面拖一道中灰
    if (cur.tear > 0.1) {
      const n = 2 + Math.round(cur.tear * 5);
      for (let i = 0; i < n; i++) put(13 - (i > 3 ? 1 : 0), 16 + i, i === n - 1 ? ON : MID);
      if (cur.tear > 0.6) put(12, 16 + n, MID);
    }
    // 冷汗：右额角一滴
    if (cur.sweat > 0.2) {
      put(40, 4, MID); put(40, 5, MID); put(39, 6, ON); put(40, 6, ON); put(41, 6, MID); put(40, 7, ON);
    }
    // 嘴
    const my = 24;
    const shift = Math.round(cur.side * 3); // 嘴歪向一边
    if (data.talking && !reduce.matches) {
      // 说话：不张嘴，嘴线一会儿长一会儿短、中间轻轻往下动，下唇一道暗灰
      const k = Math.round((Math.sin(now / 90) + Math.sin(now / 53)) * 0.75 + 1.5); // 0..3
      const half = 4 - (k === 3 ? 1 : 0);
      const bend = Math.round(Math.max(0, cur.smile) * 2);
      for (let x = 24 - half; x <= 23 + half; x++) {
        const d = Math.abs(x - 23.5) / half;
        put(x, my - Math.round(bend * d * d) + (k >= 2 && Math.abs(x - 23.5) < 1.5 ? 1 : 0));
      }
      line(22, 25, my + 2, DIM);
    } else if (cur.mouthO > 0.35) {
      // 吃惊、害怕：一张小小的、抿着的嘴，越吃惊越短
      const half = cur.mouthO > 0.7 ? 2 : 3;
      line(24 - half, 23 + half, my);
      line(23, 24, my + 1, DIM);
    } else {
      // 一条线，两头按 smile 往上（笑）或往下（难过）弯；歪嘴时一边高一边低。再开心也只是笑，不张嘴
      const bend = Math.round(cur.smile * 3);
      const tight = cur.anger > 0.5; // 生气：嘴抿紧、变短
      const x0 = tight ? 20 : 19, x1 = tight ? 27 : 28;
      for (let x = x0; x <= x1; x++) {
        const d = Math.abs(x - 23.5) / 4.5;
        const tilt = cur.side > 0.3 ? Math.round((x - 23.5) / 4.5 * -cur.side * 1.5) : 0;
        put(x + shift, my - Math.round(bend * d * d) + tilt);
      }
      // 下唇一道暗灰；嘴角的阴影跟着往上或往下
      line(22 + shift, 25 + shift, my + 2, DIM);
      if (cur.smile < -0.4) { put(x0 - 1 + shift, my + 2, DIM); put(x1 + 1 + shift, my + 2, DIM); }
      else if (cur.smile > 0.3) { put(x0 - 1 + shift, my - 3, DIM); put(x1 + 1 + shift, my - 3, DIM); } // 酒窝
      if (cur.smile > 0.6) { put(x0 + shift, my - 3); put(x1 + shift, my - 3); } // 笑得深：嘴角再往上翘一格
    }
    // 睡着：Zz 慢慢往上飘
    if (data.asleep) {
      const t = reduce.matches ? 0 : (now / 1400) % 1;
      [[36, 11, 3], [39, 6, 4]].forEach(([zx, zy, s], i) => {
        const yy = zy - Math.round(((t + i * 0.5) % 1) * 3);
        line(zx, zx + s - 1, yy, colors.amber);
        line(zx, zx + s - 1, yy + s - 1, colors.amber);
        for (let k = 1; k < s - 1; k++) put(zx + s - 1 - k, yy + k, colors.amber);
      });
    }
    // 在想事：右上角三个点一个个亮，没亮的是暗灰
    if (data.busy && !data.asleep) {
      const k = reduce.matches ? 3 : 1 + Math.floor(now / 400) % 3;
      for (let i = 0; i < 3; i++) put(36 + i * 3, 3, i < k ? colors.amber : DIM);
    }

    // 画：每个灯一个小方块；灭的灯也画出来（暗），像一块真的灯屏
    g.fillStyle = colors.bg;
    g.fillRect(0, 0, canvas.width, canvas.height);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const c = px.get(`${x},${y}`) ?? OFF;
      g.fillStyle = typeof c === 'number' ? colors.levels[c] : c;
      g.fillRect(x * CELL + 1, y * CELL + 1, CELL - 1, CELL - 1);
    }
    if (flash && now < flash.until) {
      g.globalAlpha = (flash.until - now) / 600;
      g.strokeStyle = flash.color;
      g.lineWidth = 4;
      g.strokeRect(2, 2, canvas.width - 4, canvas.height - 4);
      g.globalAlpha = 1;
    }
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
