// 定时：它答应用户“明早八点提醒你”“每天帮你看看新闻”，就定一件事，到点了服务器叫它起来去做，做完主动告诉用户。
// 时间都按用户那边的钟（zone.js），不按服务器的。
'use strict';

const zone = require('./zone');

const MAX_ITEMS = 30;
const MIN = 60000;
const DAY = 86400000;
const REPEATS = { none: '一次', daily: '每天', weekdays: '工作日每天', weekly: '每周', monthly: '每月' };
const WEEKDAY = '日一二三四五六';

/** 用户那边的“某年某月某日 几点几分”是哪一刻（毫秒） */
function fromWall(y, mo, d, h, mi) {
  const target = Date.UTC(y, mo - 1, d, h, mi);
  let guess = target;
  for (let k = 0; k < 3; k++) {
    const p = zone.parts(guess);
    const shown = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute);
    guess += target - shown;
  }
  return guess;
}

/**
 * 读懂“什么时候”：2026-12-01 08:30、12-01 8:30、明天 8:00、后天 20:00、08:30（今天还没到就今天，过了就明天），
 * 或 minutes（过多少分钟）。返回毫秒
 */
function parseWhen({ when, minutes }, now = Date.now()) {
  if (minutes !== undefined && minutes !== null && minutes !== '') {
    const m = Number(minutes);
    if (!Number.isFinite(m) || m < 1 || m > 60 * 24 * 366) throw new Error('minutes 要在 1 到一年之间');
    return now + Math.round(m) * MIN;
  }
  const s = String(when || '').trim().replace(/[：]/g, ':').replace(/\s+/g, ' ');
  if (!s) throw new Error('要写什么时候（when，比如 2026-12-01 08:30、明天 8:00、20:30），或者过多少分钟（minutes）');
  const today = zone.parts(now);
  let y = today.year;
  let mo = today.month;
  let d = today.day;
  let explicitDay = false;
  let rest = s;
  const full = rest.match(/^(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})日?\s*/);
  const short = !full && rest.match(/^(\d{1,2})[-/.月](\d{1,2})日?\s*/);
  const rel = !full && !short && rest.match(/^(今天|明天|后天|大后天)\s*/);
  if (full) { [y, mo, d] = [Number(full[1]), Number(full[2]), Number(full[3])]; rest = rest.slice(full[0].length); explicitDay = true; }
  else if (short) { [mo, d] = [Number(short[1]), Number(short[2])]; rest = rest.slice(short[0].length); explicitDay = true; }
  else if (rel) {
    const add = { 今天: 0, 明天: 1, 后天: 2, 大后天: 3 }[rel[1]];
    const p = zone.parts(fromWall(y, mo, d, 12, 0) + add * DAY);
    [y, mo, d] = [p.year, p.month, p.day];
    rest = rest.slice(rel[0].length);
    explicitDay = true;
  }
  let h = 9;
  let mi = 0;
  const pm = /下午|晚上|傍晚/.test(rest);
  const t = rest.match(/(\d{1,2})(?::(\d{2})|点(半|(\d{1,2})分?)?)/);
  if (t) {
    h = Number(t[1]);
    mi = t[2] ? Number(t[2]) : t[3] === '半' ? 30 : t[4] ? Number(t[4]) : 0;
    if (pm && h < 12) h += 12;
  } else if (!explicitDay) throw new Error(`看不懂这个时间：${s}`);
  if (h > 23 || mi > 59 || mo < 1 || mo > 12 || d < 1 || d > 31) throw new Error(`时间不对：${s}`);
  let at = fromWall(y, mo, d, h, mi);
  if (!explicitDay && at <= now) at = fromWall(y, mo, d, h, mi) + DAY; // 只说了几点，已经过了就是明天
  if (short && at < now - DAY) at = fromWall(y + 1, mo, d, h, mi); // 只说了月日，已经过了就是明年
  if (at < now - MIN) throw new Error(`这个时间已经过去了：${describe(at)}`);
  if (at > now + 366 * DAY) throw new Error('最多只能定到一年以后');
  return Math.max(at, now + 5000);
}

/** 重复的事，下一次是什么时候（按用户那边的日历往后推，时分不变） */
function nextTime(item, after = Date.now()) {
  const p = zone.parts(item.at);
  let at = item.at;
  for (let k = 1; at <= after && k < 800; k++) {
    if (item.repeat === 'daily' || item.repeat === 'weekdays') {
      const q = zone.parts(fromWall(p.year, p.month, p.day, 12, 0) + k * DAY);
      at = fromWall(q.year, q.month, q.day, p.hour, p.minute);
      if (item.repeat === 'weekdays' && (q.weekday === 0 || q.weekday === 6)) at = 0;
    } else if (item.repeat === 'weekly') {
      const q = zone.parts(fromWall(p.year, p.month, p.day, 12, 0) + k * 7 * DAY);
      at = fromWall(q.year, q.month, q.day, p.hour, p.minute);
    } else if (item.repeat === 'monthly') {
      const m0 = p.month - 1 + k;
      const y = p.year + Math.floor(m0 / 12);
      const mo = (m0 % 12) + 1;
      const last = new Date(Date.UTC(y, mo, 0)).getUTCDate();
      at = fromWall(y, mo, Math.min(p.day, last), p.hour, p.minute);
    } else return null;
  }
  return at > after ? at : null;
}

function describe(at, now = Date.now()) {
  const days = zone.daysBetween(now, at);
  const day = { '-1': '昨天', 0: '今天', 1: '明天', 2: '后天' }[days] || zone.dateText(at);
  return `${day} ${zone.hm(at)}`;
}
const repeatText = (item) => (item.repeat && item.repeat !== 'none' ? `${REPEATS[item.repeat]}${item.repeat === 'weekly' ? `（周${WEEKDAY[zone.parts(item.at).weekday]}）` : ''} ${zone.hm(item.at)}` : '');

/** 定好的事。saved：变了就存（server 接上） */
function createSchedule({ items = [], saved = () => {}, now = () => Date.now() } = {}) {
  const list = Array.isArray(items) ? items.filter((x) => x && x.id && Number.isFinite(x.at)) : [];
  let next = Math.max(0, ...list.map((x) => Number(String(x.id).slice(1)) || 0)) + 1;
  const persist = () => saved(list.map((x) => ({ ...x })));
  const view = (x) => ({ id: x.id, what: x.what, task: !!x.task, when: describe(x.at, now()), at: x.at, ...(repeatText(x) ? { repeat: repeatText(x) } : {}), ...(x.runs ? { done: x.runs } : {}) });

  function add({ what, when, minutes, repeat = 'none', task = false }) {
    const text = String(what || '').trim().slice(0, 500);
    if (!text) throw new Error('要写清楚到时候做什么（what）');
    const r = REPEATS[repeat] ? repeat : 'none';
    if (list.length >= MAX_ITEMS) throw new Error(`定好的事已经有 ${MAX_ITEMS} 件了，先取消几件`);
    if (r !== 'none' && list.filter((x) => x.repeat && x.repeat !== 'none').length >= 10) throw new Error('重复的事最多 10 件');
    const at = parseWhen({ when, minutes }, now());
    const item = { id: `s${next++}`, what: text, at, repeat: r, task: !!task, created: now(), runs: 0 };
    list.push(item);
    list.sort((a, b) => a.at - b.at);
    persist();
    return view(item);
  }
  function cancel(id) {
    const i = list.findIndex((x) => x.id === String(id));
    if (i < 0) throw new Error(`没有定好的事 ${id}`);
    const [gone] = list.splice(i, 1);
    persist();
    return view(gone);
  }
  /** 到点的事（每件只交出去一次：重复的推到下一次，一次性的拿掉） */
  function takeDue() {
    const t = now();
    const due = list.filter((x) => x.at <= t).map((x) => {
      const fired = { ...x, firedAt: t, late: t - x.at > 10 * MIN };
      x.runs = (x.runs || 0) + 1;
      const n = nextTime(x, t);
      if (n) x.at = n; else list.splice(list.indexOf(x), 1);
      return { ...fired, next: n ? describe(n, t) : null };
    });
    if (due.length) { list.sort((a, b) => a.at - b.at); persist(); }
    return due;
  }
  /** 推迟一会儿（它正忙） */
  function delay(id, ms) {
    const x = list.find((y) => y.id === id);
    if (x) { x.at = now() + ms; persist(); }
  }
  /** 写进“此刻的你”：接下来定好的几件事 */
  function prompt(limit = 5) {
    return list.slice(0, limit).map((x) => `- ${x.id}：${describe(x.at, now())}${repeatText(x) ? `（${repeatText(x)}）` : ''} ${x.task ? '要做' : '提醒'}：${x.what}`).join('\n') + (list.length > limit ? `\n- ……还有 ${list.length - limit} 件` : '');
  }
  return { add, cancel, takeDue, delay, prompt, list: () => list.map(view), size: () => list.length, nextAt: () => (list[0] ? list[0].at : null) };
}

module.exports = { createSchedule, parseWhen, nextTime, fromWall, describe, REPEATS };
