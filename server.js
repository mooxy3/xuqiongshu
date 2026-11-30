// 本地服务：只监听本机。用法：node server.js [--open]
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { exec } = require('child_process');
const { Memory, RULES: MEMORY_RULES } = require('./src/memory');
const { structuredJSON } = require('./src/export');
const { runTurn, runErrand, splitReply, setSelfcode, setEmbedder, setFiles, setMade, setSchedule, TOOLS } = require('./src/agent');
const { createMade } = require('./src/made');
const { createSchedule } = require('./src/schedule');
const { createFiles } = require('./src/files');
const { createSelfcode, nodeTests } = require('./src/selfcode');
const { createEmbedder } = require('./src/embed');
const { createWorld } = require('./src/inworld');
const { complete, listModels, onUsage, setWorld } = require('./src/llm');
const { runSleep, runTidy, TIDY_MIN } = require('./src/sleep');
const { SLEEP } = require('./src/clock');
const sound = require('./src/sound');
const extra = require('./src/extra');
const { createVoicepack } = require('./src/voicepack');
const { runMusing, runWindDown } = require('./src/musing');
const { Stream, agoText } = require('./src/stream');
const { createVision } = require('./src/vision');
const { openStore } = require('./src/local-store');
const { BatchLog, PartStore } = require('./src/db-persistence');

async function boot() {

const DATA = process.env.MEMORY_DATA_DIR || path.join(__dirname, 'data');
const ACCOUNT_ID = String(process.env.GM_ACCOUNT_ID || 'local');
if (!/^(?:\d+|local)(?:a\d+)?$/.test(ACCOUNT_ID)) throw new Error('GM_ACCOUNT_ID 无效，拒绝启动');
// 可以有几个她（编号 local、locala2……）：记忆各自分开，模型设置默认大家共用
const OWNER_ID = ACCOUNT_ID.replace(/a\d+$/, '');
const CONFIG_COLLECTION = `gm_u${OWNER_ID}_state`;
const DB = openStore(process.env.GM_STORE || path.join(DATA, 'store.sqlite'));
const COLLECTIONS = { state: `gm_u${ACCOUNT_ID}_state`, chat: `gm_u${ACCOUNT_ID}_chat`, log: `gm_u${ACCOUNT_ID}_log`, vec: `gm_u${ACCOUNT_ID}_vec` };
for (const name of Object.values(COLLECTIONS)) await DB.ensureCollection(name);
const memoryStore = new PartStore(DB, COLLECTIONS.state, 'mem');
const historyStore = new PartStore(DB, COLLECTIONS.chat, 'chat');
const batchLog = new BatchLog(DB, COLLECTIONS.log);
const loadedMemory = await memoryStore.load();
const loadedHistory = await historyStore.load();
const archivedDocs = await DB.list(COLLECTIONS.chat, { prefix: 'a.' });
let archivedHistory = archivedDocs.flatMap((row) => Array.isArray(row.data?.rows) ? row.data.rows : []);
let archiveSeq = archivedDocs.reduce((max, row) => Math.max(max, Number(row.id.slice(2)) || 0), 0);
const usageRows = await batchLog.load('usage');
let streamRows = await batchLog.load('stream');
const settingDocs = await DB.list(COLLECTIONS.state, { prefix: 'set.' });
const settingsCache = new Map(settingDocs.map((row) => [row.id.slice(4), row.data]));
const streamResetAt = Number(settingsCache.get('stream-reset')?.at) || 0;
const archiveResetAt = Number(settingsCache.get('archive-reset')?.at) || 0;
streamRows = streamRows.filter((row) => Number(row.at) > streamResetAt);
archivedHistory = archivedHistory.filter((row) => Number(row.at) > archiveResetAt);
await DB.ensureCollection(CONFIG_COLLECTION);
// 本机版的多会话：共用的那份 API 设置存在最早那个她那里，大家读同一份（单独用一套的存在自己这里）
const SHARED_LOCAL = !!process.env.MEMORY_SHARED_CONFIG;
if (SHARED_LOCAL && OWNER_ID !== ACCOUNT_ID) {
  const shared = await DB.get(CONFIG_COLLECTION, 'set.config');
  if (shared) settingsCache.set('config', shared.data); else settingsCache.delete('config');
}
const PUBLIC = path.join(__dirname, 'public');
// 多会话（start.js 启动的）：API 设置默认用所有会话共用的那一份；这个会话也可以单独用一份（config.own.json）
const SHARED_CONFIG = process.env.MEMORY_SHARED_CONFIG || null;
const HUB_TOKEN = process.env.HUB_TOKEN || '';
const FILES = {
  memory: 'memory', config: 'config', ownConfig: 'ownConfig', modelConfig: 'model-config', history: 'history',
  archive: 'history-archive', stream: 'stream', usage: 'usage', embeddings: 'embeddings', skills: 'skills',
  prompt: 'prompt', body: 'body', ui: 'ui', methods: 'methods', proposals: 'selfcode-proposals', streamReset: 'stream-reset', archiveReset: 'archive-reset',
  zone: 'zone', channels: 'channels', schedule: 'schedule',
};
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.woff2': 'font/woff2' };

fs.mkdirSync(DATA, { recursive: true });
onUsage((row) => {
  usageRows.push(row);
  batchLog.append('usage', row).catch((error) => console.warn(`[用量] 保存失败：${error.message}`));
});
const voicepack = createVoicepack({ root: process.env.MEMORY_VOICES_ROOT || DATA, /* 多会话里，装好的本地声音大家共用 */ engine: process.platform === 'win32' ? path.join(__dirname, 'tools', 'sherpa-onnx', 'tts-utf8.exe') : path.join(__dirname, 'tools', 'sherpa-onnx', 'bin', 'sherpa-onnx-offline-tts') });
sound.setPack(voicepack);
voicepack.loadEdge(); // 先把 Edge 的声音列好，她挑的时候才认得
const selfcode = createSelfcode({ root: __dirname, data: DATA, runTests: nodeTests(__dirname), initialProposals: load(FILES.proposals, []), saveProposals: (value) => store(FILES.proposals, value) });
setSelfcode(selfcode);
// 用户所在的时区：浏览器打开时告诉过的，按那边的钟算几点、今天昨天；没告诉过用服务器的
const zone = require('./src/zone');
zone.setZone(load(FILES.zone, {}).name);
// 对方发来的文件：文字存在数据库里
const files = await createFiles({ db: DB, collection: COLLECTIONS.state, pdfRoot: path.join(__dirname, 'tools', 'files') });
require('./src/web').setPdfRoot(path.join(__dirname, 'tools', 'files')); // 网上的 PDF 也用这套读
setFiles(files);
const MAX_FILES = 3;
// 她做出来交给对方的文件（Word、Excel、PPT、PDF……）：存在数据目录里；PDF 要用浏览器印
const made = createMade({ dir: path.join(DATA, 'made'), pdf: require('./src/snapshot').findBrowser() ? (() => { let b = null; return (html) => (b || (b = require('./src/browser').createBrowser())).pdf(html); })() : null });
setMade(made);
// 定好的事：到点了叫她起来做
const scheduler = createSchedule({ items: load(FILES.schedule, []), saved: (items) => store(FILES.schedule, items) });
setSchedule(scheduler);
// 她对外能做的事，对方可以在设置里开关
const skills = require('./src/skills');
const serverHas = []; // 这台服务器有的条件
skills.setup({ off: (load(FILES.skills, {}).off) || [], on: (load(FILES.skills, {}).on) || [], has: serverHas, probe: { paint: () => paintReady() } });
extra.set(load(FILES.prompt, {}).text);
// 她自己总结的做法：存在数据库里
const methods = require('./src/methods');
methods.setup({ list: load(FILES.methods, {}).items || [], save: (items) => store(FILES.methods, { items }) });
// 按意思找记忆：本地小模型。启动后在后台给记忆算向量，之后每隔两分钟补上新变的；模型不在就当没有
// 向量按 id 分进 256 个桶（按 id 的 sha1 前两位），一个桶一个文档（vb.00 ~ vb.ff），每条是 int8；以前一条一个文档（v.<id>，float32）的读进来后换成桶再删掉
const vectorBucketOf = (id) => `vb.${crypto.createHash('sha1').update(String(id)).digest('hex').slice(0, 2)}`;
const vectorBuckets = new Map(); // 文档 id → { id: 行 }
const vectors = {};
for (const doc of await DB.list(COLLECTIONS.vec, { prefix: 'vb.' })) {
  const rows = doc.data && doc.data.rows && typeof doc.data.rows === 'object' ? doc.data.rows : {};
  vectorBuckets.set(doc.id, rows);
  Object.assign(vectors, rows);
}
const legacyVectorDocs = await DB.list(COLLECTIONS.vec, { prefix: 'v.' });
const vectorDirty = new Set();
let vectorFlush = null;
function markVector(id, row) {
  const b = vectorBucketOf(id);
  if (!vectorBuckets.has(b)) vectorBuckets.set(b, {});
  if (row) vectorBuckets.get(b)[id] = row;
  else delete vectorBuckets.get(b)[id];
  vectorDirty.add(b);
}
async function flushVectors() {
  while (vectorDirty.size) {
    const b = vectorDirty.values().next().value;
    vectorDirty.delete(b);
    const rows = vectorBuckets.get(b) || {};
    if (Object.keys(rows).length) await DB.put(COLLECTIONS.vec, b, { rows });
    else await DB.del(COLLECTIONS.vec, b).catch(() => {});
  }
}
const saveVectorsSoon = () => {
  if (!vectorFlush) vectorFlush = new Promise((resolve) => setTimeout(resolve, 300)).then(flushVectors).catch((err) => console.error(`[向量] 保存失败：${err.message}`)).finally(() => { vectorFlush = null; if (vectorDirty.size) saveVectorsSoon(); });
  return vectorFlush;
};
if (legacyVectorDocs.length) {
  const { fromRow, toRow } = require('./src/embed');
  for (const doc of legacyVectorDocs) {
    const id = doc.data && doc.data.id;
    if (!id || vectors[id]) continue;
    const v = fromRow(doc.data);
    if (!v) continue;
    vectors[id] = toRow(v.h, v);
    markVector(id, vectors[id]);
  }
  await flushVectors();
  for (const doc of legacyVectorDocs) await DB.del(COLLECTIONS.vec, doc.id).catch(() => {});
  console.log(`[向量] 旧格式 ${legacyVectorDocs.length} 条已换成 int8 分桶存`);
}
const embedder = createEmbedder({
  root: path.join(__dirname, 'tools', 'embed'), vectors,
  saveVector: async (id, row) => { markVector(id, row); saveVectorsSoon(); },
  deleteVector: async (id) => { markVector(id, null); saveVectorsSoon(); },
});
setEmbedder(embedder);
// 发给模型前，把“用户/数据源/隧道/程序关了”换成她的说法（对方的名字认出来了就用名字）
setWorld(createWorld(() => memory.userNames()[0] || null));
let restarting = false;
const BOOT = Date.now().toString(36);
let unheard = { reason: '', at: 0 };
/** 改了服务端代码：存好记忆，关掉自己，换一个新进程接着跑。 */
function restartSelf() {
  if (restarting) return;
  restarting = true;
  stopMuse().catch(() => {}).finally(async () => {
    await Promise.allSettled([memoryStore.save(memory), historyStore.save(history), batchLog.flush()]);
    broadcast({ type: 'restarting' });
    for (const c of clients) c.end();
    server.close(() => {
      const log = fs.openSync(path.join(DATA, 'server.log'), 'a');
      const child = require('child_process').spawn(process.execPath, [path.join(__dirname, 'server.js')], { cwd: __dirname, detached: true, stdio: ['ignore', log, log], windowsHide: true });
      child.unref();
      process.exit(0);
    });
    server.closeAllConnections();
  });
}

function load(file, fallback) {
  return settingsCache.has(file) ? structuredClone(settingsCache.get(file)) : fallback;
}
function store(file, value) {
  if (file === FILES.memory) return memoryStore.save(value).catch((error) => console.error(`[记忆] 保存失败：${error.message}`));
  if (file === FILES.history) return historyStore.save(value).catch((error) => console.error(`[聊天] 保存失败：${error.message}`));
  const plain = value && typeof value.toJSON === 'function' ? value.toJSON() : structuredClone(value);
  settingsCache.set(file, plain);
  return DB.put(SHARED_LOCAL && file === FILES.config ? CONFIG_COLLECTION : COLLECTIONS.state, `set.${file}`, plain).catch((error) => console.error(`[设置] ${file} 保存失败：${error.message}`));
}
const savedMemory = loadedMemory.found ? loadedMemory.value : {};
const EMPTY_CONFIG = { format: 'openai', baseUrl: '', apiKey: '', model: '' };
const ownConfig = () => !!SHARED_CONFIG && settingsCache.has(FILES.ownConfig);
/** 现在读写的是哪份 API 设置。 */
const configFile = () => (SHARED_CONFIG && ownConfig() ? FILES.ownConfig : FILES.config);
let config = load(configFile(), EMPTY_CONFIG);
// 本机版：别的会话改了共用的 API 设置，用共用设置的这边几秒内跟着换
if (SHARED_LOCAL) setInterval(async () => {
  const doc = await DB.get(CONFIG_COLLECTION, 'set.config').catch(() => undefined);
  if (doc === undefined) return;
  const next = doc ? doc.data : null;
  if (JSON.stringify(next) === JSON.stringify(settingsCache.get(FILES.config) ?? null)) return;
  if (next) settingsCache.set(FILES.config, next); else settingsCache.delete(FILES.config);
  if (!ownConfig()) config = load(configFile(), EMPTY_CONFIG);
}, 5000).unref();
// 共用的那份被别的会话改了：用共用设置的会话跟着换
let history = loadedHistory.found && Array.isArray(loadedHistory.value) ? loadedHistory.value : [];
const stream = new Stream({ entries: streamRows, onAppend: (entry) => batchLog.append('stream', entry).catch((error) => console.warn(`[经历流] 保存失败：${error.message}`)) });
// 第一次启用经历流：把已有的聊天记录和离开日志并进来
if (!stream.entries.length) {
  const at = savedMemory.lastChat || Date.now();
  for (const m of history.slice(-30)) {
    if (m.content) stream.seed({ at, kind: m.role === 'user' ? 'heard' : 'said', text: m.content });
  }
  const KINDS = { 想到: 'thought', 放到手边: 'put', 做完了: 'cleared' };
  for (const a of savedMemory.away || []) stream.seed({ at: a.at, kind: KINDS[a.kind] || 'thought', text: `${a.kind}：${a.text}` });
}
let memory = new Memory(savedMemory, { stream });
// 永不疲劳是设置，不是记忆：换了记忆（导入、清空）也照样带着
const applyBody = () => { memory.inner.tireless = !!load(FILES.body, {}).tireless; };
applyBody();
// 装了本机看图模型时，图片交给 start.js 开的看图服务（本机 CPU 小模型）；没装就用 API 设置里的模型
const vision = createVision({ dir: path.join(DATA, 'images'), getConfig: () => config, getMemory: () => memory, sight: process.env.VISION_SOCKET ? require('./src/see-local').sightClient(process.env.VISION_SOCKET) : null });
let running = null;
let sleeping = null;
let errand = null; // 到点了在做定好的事
// 睡觉只看困不困：困了（或困过头了）就去睡，不看多久没人说话；太激动、或正在傍晚最清醒那段时，困了也睡不着（困过头了照样睡）
const sleepDue = () => memory.exhausted() || (memory.inner.tired() && !memory.sleepBlocked());
let musing = null;
// 不必等你安静多久：到了她该起来的时候、手上没在跟你说话，她就去做自己的事；你一开口它就停下
const MUSE_TICK_MS = Number(process.env.MUSE_TICK_MS) || 60 * 1000; // 多久看一次是不是到时候了
const MUSE_DAILY = Number(process.env.MUSE_DAILY) || 300; // 自己的时间每天最多调用模型的次数，控制费用
let freeTime = false;
let needsWindDown = false;
const OFF_AFTER_MS = 15 * 60 * 1000; // 超过这么久没有心跳，就算程序关过
const IMAGE_ROUTE = /^\/api\/image\/(img-\d+)$/;
const MAX_IMAGES = 4;
const clients = new Set();
const PRESENCE_GRACE_MS = Number(process.env.PRESENCE_GRACE_MS) || 30000; // 刷新页面不算离开
let leaving = null;
/** 看有没有页面连着。断开后等一会儿还没连回来，才算关了。 */
function checkPresence() {
  clearTimeout(leaving);
  if (clients.size) {
    if (memory.setPresence(true)) store(FILES.memory, memory);
    return;
  }
  leaving = setTimeout(() => {
    if (!clients.size && memory.setPresence(false)) store(FILES.memory, memory);
  }, PRESENCE_GRACE_MS);
  leaving.unref();
}
// 它自己的图：画的画、截的网页
const OWN_IMAGES = new Set(['drawn', 'painted', 'page']);
const HISTORY_KEEP = 500; // 聊天栏留多少条
const talk = () => history;
/** 聊天栏只留最近这些；更早的挪进归档，不丢。 */
function trimHistory() {
  if (history.length <= HISTORY_KEEP) return;
  const over = history.slice(0, history.length - HISTORY_KEEP);
  archivedHistory.push(...over);
  const id = `a.${String(++archiveSeq).padStart(16, '0')}`;
  DB.put(COLLECTIONS.chat, id, { rows: over }).catch((error) => console.warn(`[聊天归档] 保存失败：${error.message}`));
  history = history.slice(-HISTORY_KEEP);
}
/** 全部聊天记录：归档的 + 聊天栏里的，按时间排好。 */
function allHistory() {
  return [...archivedHistory, ...history].sort((a, b) => a.at - b.at);
}
/** 它在聊天栏里给你看过的图（画的、截的、网上看的），一直留在聊天栏里：原图不被清掉，同一张不重复出现。 */
function showsInChat(e) {
  if (e.type !== 'image' || e.by === 'user') return false;
  if (history.some((m) => m.images && m.images.includes(e.id))) return false;
  const image = memory.images.find((i) => i.id === e.id);
  if (image) image.kept = true;
  return true;
}
const drawings = () => memory.images.filter((i) => OWN_IMAGES.has(i.by)).map(({ id, at, by, description, url }) => ({ id, at, kind: by, about: by === 'page' ? (url || '') : (description || '') })).reverse();
const view = () => ({ ...memory.snapshot(), sleeping: !!sleeping, free: freeTime, drawings: drawings().length, doing });

// 她此刻在干什么：聊天框里她那边的小提示
const DOING = {
  deep_search: '在深入查资料', library: '在翻资料', run_code: '在算东西', make_file: '在做文件', schedule: '在定时间',
  web_search: '在网上查东西', image_search: '在网上找图', read_page: '在看网页', page_screenshot: '在看网页长什么样', browse: '在逛网页', view_image: '在看图', look_at: '在看图',
  screenshot: '在看屏幕', check_clock: '在看时间', jot: '在记一个念头', put_down: '在记下要做的事', clear_desk: '在收拾手边的事',
  draw: '在画画', write: '在写东西', read_notebook: '在翻本子', edit_notebook: '在改本子', feel: '在体会自己的感受', want: '在想自己想要什么', believe: '在想事情', attend: '在把注意力放到一件事上', foresee: '在琢磨自己', settle: '在想事情',
  go_to_sleep: '准备去睡了', recall: '在回想', remember: '在回想', read_source: '在回想', rest: '在休息',
  say: '在想跟你说什么', thought_of_user: '在想你', work_on: '在做手边的事',
};
let doing = '';
function setDoing(text) {
  if (text === doing) return;
  doing = text;
  broadcast({ type: 'doing', text });
}
function broadcast(event) {
  if (event.type === 'doing' && event.tool) {
    if (DOING[event.tool]) setDoing(DOING[event.tool]);
    return;
  }
  const line = `data: ${JSON.stringify(event)}\n\n`;
  for (const res of clients) res.write(line);
}
// 整张图可能有好几 MB：存盘可以很勤，但推给页面最多一秒一次（第一次立刻推，之后的合并成一次）。
// 页面打开时拿一次整张图（/api/graph），之后只推变了的神经元和隧道；隧道用短数组，省掉重复的字段名。
// 只是换个传法，图里的东西一样不少（没用几天、每次读取多少字由页面按时间和宽度现算）。
const GRAPH_EVERY_MS = 1000;
let graphSentAt = 0;
let graphTimer = null;
let graphSeq = 0;
let sentSources = new Map(); // 上次推出去的：id → 那时的样子（JSON）
let sentTunnels = new Map(); // a|b → 那时的样子
const tunnelKey = (t) => `${t.a}|${t.b}`;
const packTunnel = (t) => [t.a, t.b, t.length, t.width, t.dir || 0, (t.dormant ? 1 : 0) | (t.settled === false ? 2 : 0), t.uses || 0, t.since || 0, t.grow || 0];
/** 和上次推出去的比一比，把变了的推给开着的页面；同时记下这回的样子。 */
function flushGraph(snapshot) {
  const { sources, tunnels, ...rest } = snapshot;
  const nextSources = new Map();
  const changedSources = [];
  for (const s of sources) {
    const json = JSON.stringify(s);
    nextSources.set(s.id, json);
    if (sentSources.get(s.id) !== json) changedSources.push(s);
  }
  const gone = [...sentSources.keys()].filter((id) => !nextSources.has(id));
  const nextTunnels = new Map();
  const packed = [];
  const changedTunnels = [];
  for (const t of tunnels) {
    const row = packTunnel(t);
    const json = JSON.stringify(row);
    const k = tunnelKey(t);
    packed.push(row);
    nextTunnels.set(k, json);
    if (sentTunnels.get(k) !== json) changedTunnels.push(row);
  }
  const cut = [...sentTunnels.keys()].filter((k) => !nextTunnels.has(k));
  sentSources = nextSources;
  sentTunnels = nextTunnels;
  const prev = graphSeq;
  graphSeq += 1;
  if (clients.size) broadcast({ type: 'graph-delta', seq: graphSeq, prev, now: Date.now(), cpw: MEMORY_RULES.charsPerWidth, base: rest, sources: changedSources, gone, tunnels: changedTunnels, cut });
  return { ...rest, sources, tunnels: packed, packed: 1, seq: graphSeq, now: Date.now(), cpw: MEMORY_RULES.charsPerWidth };
}
/** 整张图（给刚打开的页面）：先把这之前的变化推给别的页面，拿到的序号之后的变化都会再推。 */
const packedGraph = () => flushGraph(view());
function pushGraph() {
  clearTimeout(graphTimer);
  graphTimer = null;
  graphSentAt = Date.now();
  if (clients.size) flushGraph(view()); // 没人看就不算；有人打开页面时会先对一次
}
function commit() {
  store(FILES.memory, memory);
  for (const e of memory.drainEvents()) broadcast({ type: 'growth', ...e });
  const wait = GRAPH_EVERY_MS - (Date.now() - graphSentAt);
  if (wait <= 0) pushGraph();
  else if (!graphTimer) graphTimer = setTimeout(pushGraph, wait);
}

function startSleep() {
  if (memory.inner.tireless || sleeping || running || musing || tidying || errand) return false;
  const controller = new AbortController();
  sleeping = { controller };
  memory.inner.fallAsleep(Date.now());
  broadcast({ type: 'sleep', state: 'start' });
  setDoing('在睡觉');
  const ready = config.baseUrl && config.model;
  sleeping.promise = runSleep({ memory, cfg: ready ? config : null, emit: broadcast, save: commit, signal: controller.signal })
    .then(async (summary) => {
      // 整理完了也接着睡，真实地睡上几个小时，困意退下去自己醒；有人叫就醒
      const woken = summary.interrupted || await sleepOn(controller.signal);
      summary.interrupted = woken;
      if (summary.processed || summary.retold || summary.generalized) memory.record('slept', `整理了 ${summary.processed} 个念头，留下 ${summary.kept}，忘掉 ${summary.forgotten}${summary.generalized ? `，总结出 ${summary.generalized} 条规律` : ''}`);
      broadcast({ type: 'sleep', state: 'end', summary });
    })
    .catch((err) => broadcast({ type: 'sleep', state: 'end', error: err.message }))
    .finally(() => {
      sleeping = null;
      setDoing('');
      memory.inner.wakeUp(Date.now());
      commit();
    });
  return true;
}
/** 睡着：每分钟看一次，睡够了（或睡太久）就自然醒。返回 true 表示是被叫醒的。 */
function sleepOn(signal) {
  const until = Date.now() + SLEEP.maxHours * 3600000;
  return new Promise((resolve) => {
    const check = () => {
      memory.inner.tick(Date.now());
      if (signal.aborted) return done(true);
      if (memory.inner.restedEnough() || Date.now() >= until) return done(false);
      return undefined;
    };
    const timer = setInterval(check, 60000);
    const done = (woken) => { clearInterval(timer); signal.removeEventListener('abort', onAbort); resolve(woken); };
    const onAbort = () => done(true);
    signal.addEventListener('abort', onAbort);
    check();
  });
}
async function wake() {
  if (!sleeping) return;
  sleeping.controller.abort();
  await sleeping.promise;
}
function startMuse({ manual = false } = {}) {
  if (musing || sleeping || running || tidying || errand || !config.baseUrl || !config.model) return false;
  if (!Object.keys(memory.sources).length || (!manual && !memory.museAllowed(MUSE_DAILY))) return false;
  const controller = new AbortController();
  musing = { controller };
  const emit = (e) => {
    if (showsInChat(e)) {
      history.push({ role: 'assistant', content: '', images: [e.id], proactive: true, at: Date.now() });
      trimHistory();
      store(FILES.history, history);
    }
    if (e.type === 'made') keepMade(e.file);
    broadcast(e);
  };
  const speak = speakOut;
  freeTime = true;
  setDoing('在自己待着');
  commit();
  musing.promise = runMusing({ memory, cfg: config, emit, speak, counted: !manual, dailyLimit: MUSE_DAILY, vision, save: commit, signal: controller.signal })
    .catch((err) => {
      if (!controller.signal.aborted) broadcast({ type: 'action', text: `自己的时间里模型出错：${err.message}`, ids: [] });
    })
    .finally(() => {
      musing = null;
      freeTime = false;
      needsTidy = true;
      setDoing(sleeping ? '在睡觉' : '在休息'); // 自己的时间过完，歇着，直到你来找它或它再起来
      commit();
    });
  return true;
}
/** 交给你的文件：聊天记录里只留这几样 */
function madeCard(m) {
  return { id: m.id, name: m.name, kind: m.kind, size: m.size };
}
/** 不是聊天时做出来的文件，单独放进聊天记录 */
function keepMade(file) {
  history.push({ role: 'assistant', content: '', made: [madeCard(file)], proactive: true, at: Date.now() });
  trimHistory();
  store(FILES.history, history);
}
/** 她主动说的话（自己的时间里、定好的事做完）：进经历、进聊天记录、推给页面 */
function speakOut(text) {
  const parts = splitReply(text);
  if (!parts.length) return;
  for (const part of parts) {
    memory.record('said', part, { proactive: true });
    history.push({ role: 'assistant', content: part, proactive: true, at: Date.now() });
  }
  trimHistory();
  store(FILES.history, history);
  broadcast({ type: 'spoke', parts });
}
// 到点了：叫醒她（像闹钟）、停下自己的事，去做定好的那件，做完主动告诉你。你正在跟她说话就等这句说完
async function runDueErrands() {
  if (errand || running) return;
  if (!scheduler.nextAt() || scheduler.nextAt() > Date.now()) return;
  let cantThink = !config.baseUrl || !config.model;
  if (cantThink) { // 想不了事：提醒照样按时说一句，要做的事说明没做成
    for (const item of scheduler.takeDue()) speakOut(item.task ? `到了定好的时间要做：${item.what}。现在没法做（没有可用的模型或今天的用量到了），这次没做成` : `提醒你：${item.what}`);
    broadcast({ type: 'schedule' });
    return;
  }
  const controller = new AbortController();
  errand = { controller };
  errand.promise = (async () => {
    await wake();
    await stopTidy();
    await stopMuse();
    for (const item of scheduler.takeDue()) {
      if (controller.signal.aborted) break;
      setDoing(item.task ? '在做定好的事' : '到点了，来提醒你');
      broadcast({ type: 'action', text: `到点了：${item.what.slice(0, 60)}`, ids: [] });
      try {
        const reply = await runErrand({
          memory, cfg: config, item, vision, signal: controller.signal, save: commit,
          emit: (e) => { if (showsInChat(e)) { history.push({ role: 'assistant', content: '', images: [e.id], proactive: true, at: Date.now() }); trimHistory(); store(FILES.history, history); } if (e.type === 'made') keepMade(e.file); broadcast(e); },
        });
        speakOut(reply || (item.task ? '' : `提醒你：${item.what}`));
      } catch (err) {
        if (!controller.signal.aborted) {
          broadcast({ type: 'action', text: `定好的事没做成：${err.message}`, ids: [] });
          if (!item.task) speakOut(`提醒你：${item.what}`); // 模型出错也要把提醒送到
        }
      }
      broadcast({ type: 'schedule' });
    }
  })().finally(() => {
    errand = null;
    setDoing('');
    needsTidy = true;
    commit();
  });
}
setInterval(() => { runDueErrands().catch(() => {}); }, 20000).unref();

async function stopMuse() {
  if (!musing) return;
  musing.controller.abort();
  await musing.promise;
}
function startWindDown() {
  if (musing || sleeping || running || tidying || errand || !config.baseUrl || !config.model) return false;
  needsWindDown = false;
  if (!memory.museAllowed(MUSE_DAILY)) return false;
  const controller = new AbortController();
  musing = { controller };
  setDoing('在回想刚才聊的');
  musing.promise = runWindDown({ memory, cfg: config, getHistory: talk, emit: broadcast, signal: controller.signal })
    .catch((err) => {
      if (!controller.signal.aborted) broadcast({ type: 'action', text: `收尾时模型出错：${err.message}`, ids: [] });
    })
    .finally(() => {
      musing = null;
      setDoing('');
      commit();
      needsTidy = true;
      setImmediate(startTidy);
    });
  return true;
}
// ---------- 永不疲劳：不睡觉，念头攒下就整理；睡眠里其余的整理每过一天醒着做一次 ----------
let tidying = null;
let needsTidy = false;
let lastTidyAt = 0;
const DEEP_EVERY_MS = 24 * 3600000;
const TIDY_COOLDOWN_MS = 10 * 60 * 1000;
const tidyDeepDue = () => Date.now() - (memory.psyche.sleptAt || 0) >= DEEP_EVERY_MS;
function startTidy() {
  if (!memory.inner.tireless || tidying || sleeping || running || musing || errand) return false;
  const deep = tidyDeepDue();
  if (!deep) {
    if (memory.cache.length < TIDY_MIN) { needsTidy = false; return false; }
    if (memory.cache.length < 40 && Date.now() - lastTidyAt < TIDY_COOLDOWN_MS) return false;
  }
  if (!memory.cache.length && !deep) { needsTidy = false; return false; }
  needsTidy = false;
  lastTidyAt = Date.now();
  const controller = new AbortController();
  tidying = { controller };
  const ready = config.baseUrl && config.model;
  setDoing('在整理念头');
  tidying.promise = runTidy({ memory, cfg: ready ? config : null, emit: broadcast, save: commit, signal: controller.signal, deep })
    .then((r) => {
      if (r.processed) memory.record('did', `把攒下的念头整理了：${r.processed} 个，留下 ${r.kept}，忘掉 ${r.forgotten}${r.generalized ? `，总结出 ${r.generalized} 条规律` : ''}`);
      if (r.interrupted) needsTidy = true; // 被打断了，回头接着整理
    })
    .catch((err) => broadcast({ type: 'action', text: `整理念头时出错：${err.message}`, ids: [] }))
    .finally(() => {
      tidying = null;
      setDoing('');
      commit();
    });
  return true;
}
async function stopTidy() {
  if (!tidying) return;
  tidying.controller.abort();
  await tidying.promise;
}
async function setTireless(on) {
  if (on === memory.inner.tireless) return;
  memory.inner.tick(Date.now());
  if (on) {
    await wake(); // 睡着的话，叫醒
    memory.inner.strain = 0;
  }
  memory.inner.tireless = on;
  memory.record('changed', on
    ? '对方在设置里给你开了永不疲劳：从现在起你不会累、不会困，也不用睡觉；念头一攒下就会被整理进记忆'
    : '对方在设置里关掉了永不疲劳：从现在起你又会累、会困，要睡觉了');
  await store(FILES.body, { tireless: on });
  needsTidy = on;
  commit();
}

setInterval(() => {
  const now = Date.now();
  if (needsWindDown) { // 说完一轮，先回看刚才聊的（不等你停多久）
    startWindDown();
    return;
  }
  if (memory.inner.tireless && (needsTidy || tidyDeepDue()) && startTidy()) return;
  if (!sleepDue() && memory.museDue(now)) startMuse(); // 该睡了就不再起来做事
}, MUSE_TICK_MS).unref();
memory.inferOrigins(history.filter((m) => m.role === 'user').map((m) => m.content));
// 关着的时候它什么也没经历，这件事本身要如实留下；遗忘照样按真实时间结算
if (Date.now() - memory.alive >= OFF_AFTER_MS) memory.record('off', `没了知觉一段时间（${agoText(Date.now() - memory.alive)}前断的）。这段时间你什么也没经历，只是时间过去了`);
memory.alive = Date.now();
memory.elapse();
memory.drainEvents();
store(FILES.memory, memory);
checkPresence(); // 上次关程序时页面开着、这次没有连回来，也要算关了
setInterval(() => {
  memory.alive = Date.now();
  if (!running && !sleeping && memory.elapse()) commit();
  else store(FILES.memory, memory);
}, 5 * 60 * 1000).unref();
setInterval(() => {
  if (sleepDue()) startSleep();
}, 60000).unref();

const indexMeaning = () => { if (!running) embedder.index(memory).catch(() => {}); };
setTimeout(indexMeaning, 5000).unref();
setInterval(indexMeaning, 2 * 60 * 1000).unref();
// 钟的心跳：程序开着就一直走
setInterval(() => {
  memory.inner.tick(Date.now());
  // 舞台一直在走：没人说话时也有什么占着“此刻”；睡着时空着。到时候的预料按实际核对
  memory.stageTick({ asleep: !!sleeping });
  if (!sleeping && memory.checkForesee().length) commit();
  broadcast({ type: 'clock', clock: memory.inner.view(Date.now()) });
}, 30000).unref();
const APP_VERSION = require('./package.json').version;
const publicConfig = () => ({
  version: APP_VERSION,
  format: config.format,
  baseUrl: config.baseUrl,
  model: config.model,
  deepModel: config.deepModel || '', // 超级大脑用的模型（可选，同一家服务商）
  hasKey: !!config.apiKey,
  keyHint: config.apiKey ? `…${config.apiKey.slice(-4)}` : '',
  ready: !!(config.baseUrl && config.model),
  multi: !!SHARED_CONFIG, // 在多会话里
  own: ownConfig(), // 这个会话单独用一套 API
  vision: {
    format: (config.vision && config.vision.format) || 'openai',
    baseUrl: (config.vision && config.vision.baseUrl) || '',
    model: (config.vision && config.vision.model) || '',
    hasKey: !!(config.vision && config.vision.apiKey),
    keyHint: config.vision && config.vision.apiKey ? `…${config.vision.apiKey.slice(-4)}` : '',
  },
  // 搜索 API（可选）：填了 Tavily，上网搜索时多一家
  search: { tavily: !showSearch() ? { show: false } : { show: true, hasKey: !!searchKeys.tavily, canEdit: canEditSearch(), siteWide: siteWideSearch(), ...(SEARCH_ENV ? { fromEnv: true } : {}), keyHint: searchKeys.tavily && canEditSearch() ? `…${searchKeys.tavily.slice(-4)}` : '' } },
  // 画图模型（可选）：她用「用 AI 画图」时用
  paint: {
    format: 'openai',
    baseUrl: (config.paint && config.paint.baseUrl) || '',
    model: (config.paint && config.paint.model) || '',
    size: (config.paint && config.paint.size) || '',
    hasKey: !!(config.paint && config.paint.apiKey),
    keyHint: config.paint && config.paint.apiKey ? `…${config.paint.apiKey.slice(-4)}` : '',
  },
});
const paintReady = () => !!(config.paint && config.paint.baseUrl && config.paint.model);
// 搜索 API 的 Key（Tavily）：所有人共用一份
const SEARCH_ENV = String(process.env.TAVILY_API_KEY || '').trim();
const SEARCH_STORE = CONFIG_COLLECTION;
let searchKeys = { tavily: '' };
async function loadSearchKeys() {
  let tavily = SEARCH_ENV;
  if (!tavily) {
    const doc = await DB.get(SEARCH_STORE, 'search-keys').catch(() => null);
    const saved = (doc && doc.data) || {};
    tavily = String(saved.tavily || '');
  }
  searchKeys = { tavily };
  require('./src/web').setSearchKeys(searchKeys);
}
async function saveSearchKeys(next) {
  const tavily = next.tavily;
  if (tavily) await DB.put(SEARCH_STORE, 'search-keys', { tavily, at: Date.now() });
  else await DB.del(SEARCH_STORE, 'search-keys');
  searchKeys = { tavily: next.tavily };
  require('./src/web').setSearchKeys(searchKeys);
}
// 这个页面能不能改搜索 API：没用环境变量时才能改
const canEditSearch = () => !SEARCH_ENV;
const siteWideSearch = () => false;
const showSearch = () => true;
await loadSearchKeys();
setInterval(() => { loadSearchKeys().catch(() => {}); }, 60000).unref(); // 别处改了，这边也跟着换
const PAINT_SIZE = /^\d{3,4}x\d{3,4}$/;

/** 表单里正在填的这套设置（还没存）：没填新密钥时，只有地址没变才沿用已存的密钥。 */
async function candidateConfig(body) {
  const baseUrl = String(body.baseUrl || '').trim();
  const key = String(body.apiKey || '').trim();
  const saved = config;
  const apiKey = key || (saved && baseUrl === saved.baseUrl ? saved.apiKey : '') || '';
  return { format: ['anthropic', 'deepseek', 'responses'].includes(body.format) ? body.format : 'openai', baseUrl, apiKey, model: String(body.model || '').trim().slice(0, 300) };
}

/** 引用的那句：{ role: 'user' | 'assistant', text }，原文最多 300 字。不合格就当没引用。 */
function quoteOf(q) {
  if (!q || typeof q !== 'object' || !['user', 'assistant'].includes(q.role)) return null;
  const text = String(q.text || '').trim().slice(0, 300);
  return text ? { role: q.role, text } : null;
}
function send(res, status, body) {
  // 已经回过话了（比如流式的接口中途出错）：不能再回一次，否则整个服务会崩
  if (res.headersSent) { if (!res.writableEnded) res.end(); return; }
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (c) => {
      raw += c;
      if (raw.length > 12e6) { reject(new Error('内容太大')); req.destroy(); }
    });
    req.on('end', () => {
      try { resolve(raw ? JSON.parse(raw) : {}); } catch { reject(new Error('请求不是合法 JSON')); }
    });
  });
}
// 防止其他网站通过浏览器调用本机服务、读写密钥
function allowed(req) {
  const host = (req.headers.host || '').replace(/:\d+$/, '');
  if (!['localhost', '127.0.0.1'].includes(host)) return false;
  const origin = req.headers.origin;
  if (origin && origin !== `http://${req.headers.host}`) return false;
  return req.method === 'GET' || (req.headers['content-type'] || '').startsWith('application/json');
}

const VIA = Symbol('via'); // 只有服务器自己能带上（JSON 里造不出 Symbol），网页传不进来

const routes = {
  'GET /api/graph': () => packedGraph(),
  'GET /api/notebook': () => ({ pieces: memory.bookPieces() }),
  'GET /api/meaning': () => embedder.status(),
  // 用了多少 token：最近 24 小时，按用途分
  'GET /api/usage': () => {
    const since = Date.now() - 24 * 3600000;
    const rows = usageRows.filter((row) => row && row.at >= since);
    const by = {};
    for (const r of rows) {
      const b = by[r.purpose] || (by[r.purpose] = { calls: 0, input: 0, cached: 0, output: 0 });
      b.calls++; b.input += r.input; b.cached += r.cached; b.output += r.output;
    }
    const total = Object.values(by).reduce((t, b) => ({ calls: t.calls + b.calls, input: t.input + b.input, cached: t.cached + b.cached, output: t.output + b.output }), { calls: 0, input: 0, cached: 0, output: 0 });
    return { since, total, by };
  },
  'GET /api/drawings': () => ({ drawings: drawings() }),
  // 资料库：你发给她的所有文件
  'GET /api/library': () => ({ files: files.list().sort((a, b) => b.at - a.at).map(({ id, name, kind, chars, at, cut }) => ({ id, name, kind, chars, at, ...(cut ? { cut: true } : {}) })) }),
  async 'POST /api/library/delete'(body) {
    let meta;
    try { meta = await files.remove(String(body.id || '')); } catch (err) { throw Object.assign(err, { status: 404 }); }
    memory.record('changed', `用户从资料库里删掉了文件《${meta.name}》（${meta.id}），你再也读不到它了`);
    commit();
    return { ok: true };
  },
  // 定好的事
  'GET /api/schedule': () => ({ items: scheduler.list() }),
  async 'POST /api/schedule/cancel'(body) {
    let gone;
    try { gone = scheduler.cancel(String(body.id || '')); } catch (err) { throw Object.assign(err, { status: 404 }); }
    memory.record('changed', `用户取消了你定好的事（${gone.when}）：${gone.what.slice(0, 100)}`);
    commit();
    broadcast({ type: 'schedule' });
    return { ok: true };
  },
  // 她交给你的文件
  'GET /api/made': () => ({ files: made.list() }),
  async 'POST /api/sleep'() {
    if (running) throw Object.assign(new Error('AI 正在回复，稍后再睡'), { status: 409 });
    if (memory.inner.tireless) throw Object.assign(new Error('开着永不疲劳，她不睡觉'), { status: 409 });
    await stopTidy();
    await stopMuse();
    return { sleeping: startSleep() || !!sleeping };
  },
  async 'POST /api/wake'() {
    await wake();
    return { ok: true };
  },
  async 'POST /api/muse/now'() {
    if (!startMuse({ manual: true })) throw Object.assign(new Error('现在动不了：可能正忙、在睡觉、没有记忆，或没设置 API'), { status: 409 });
    return { started: true };
  },
  'GET /api/config': async () => publicConfig(),
  'GET /api/body': () => ({ tireless: memory.inner.tireless }),
  async 'POST /api/body'(body) {
    await setTireless(!!body.tireless);
    return { tireless: memory.inner.tireless };
  },
  'GET /api/prompt': () => ({ text: extra.get(), max: extra.MAX_CHARS }),
  async 'POST /api/prompt'(body) {
    const text = extra.set(body.text);
    await store(FILES.prompt, { text });
    return { text, max: extra.MAX_CHARS };
  },
  'GET /api/skills': () => ({ skills: skills.list() }),
  'GET /api/methods': () => ({ methods: methods.list() }),
  // 对方也可以替她扔掉一条做法（比如写偏了）；她会知道
  async 'POST /api/methods/drop'(body) {
    const r = methods.drop(String(body.name || ''));
    memory.record('felt', `对方把我总结的做法「${r.dropped}」删掉了`);
    commit();
    return { methods: methods.list() };
  },
  // 多会话：这个会话改用单独的一套 API（从现在用的那套抄一份起步），或者回到共用的
  async 'POST /api/config/own'(body) {
    if (!SHARED_CONFIG) throw Object.assign(new Error('不在多会话里'), { status: 400 });
    if (body.own) {
      if (!ownConfig()) await store(FILES.ownConfig, config);
    } else if (ownConfig()) { settingsCache.delete(FILES.ownConfig); DB.del(COLLECTIONS.state, `set.${FILES.ownConfig}`).catch(() => {}); }
    config = load(configFile(), EMPTY_CONFIG);
    return publicConfig();
  },
  // 会话中心要关掉她（删会话、整个关掉）：先存好再走
  'POST /api/hub/quit'(body, req) {
    if (!HUB_TOKEN || req.headers['x-hub-token'] !== HUB_TOKEN) throw Object.assign(new Error('不行'), { status: 403 });
    setTimeout(() => process.emit('SIGTERM'), 50);
    return { ok: true };
  },
  'GET /api/ui': () => ({ name: '', ...load(FILES.ui, {}) }),
  async 'POST /api/ui'(body) {
    const current = load(FILES.ui, {});
    const ui = {
      ...current,
      ...(body.name !== undefined ? { name: String(body.name || '').replace(/\s+/g, ' ').trim().slice(0, 20) } : {}),
      ...(body.performanceMode !== undefined ? { performanceMode: !!body.performanceMode } : {}),
    };
    await store(FILES.ui, ui);
    return ui;
  },
  async 'POST /api/skills'(body) {
    await store(FILES.skills, skills.set(String(body.id || ''), !!body.on));
    return { skills: skills.list() };
  },
  'GET /api/boot': () => ({ boot: BOOT }),
  // 设置里给用户挑声音：固定的 5 个女声、5 个男声（见 voicepack.js）
  'GET /api/sound-options': async () => ({ chosen: memory.sound.chosen, local: [], edge: await voicepack.loadEdge() }),
  async 'POST /api/sound-choose'(body) {
    const s = body.sound || {};
    let voice;
    if (String(s.name || '').startsWith('edge:')) {
      const e = (await voicepack.loadEdge()).find((x) => x.name === s.name);
      if (!e) throw Object.assign(new Error('没有这个声音（Edge 要联网，也要装 edge-tts）'), { status: 400 });
      voice = { engine: 'edge', name: e.name, lang: e.lang, speaker: `${e.short.replace(/^[a-z]{2}-[A-Z]{2}-/, '').replace(/Neural$/, '')} · ${e.gender}`, rate: 1, pitch: 1 };
    } else if (String(s.name || '').startsWith('local:')) {
      const v = voicepack.local().find((x) => x.name === s.name && x.works !== false);
      if (!v) throw Object.assign(new Error('没有这个声音'), { status: 400 });
      const sid = Math.max(0, Math.min(v.speakers.length - 1, Math.floor(+s.sid || 0)));
      const who = v.speakers[sid];
      voice = { engine: 'local', name: v.name, lang: /zh|multi/.test(v.name) ? 'zh' : '多语', sid, speaker: who.label, rate: 1, pitch: 1 };
    } else {
      if (!s.name) throw Object.assign(new Error('没选声音'), { status: 400 });
      voice = { name: String(s.name).slice(0, 120), lang: String(s.lang || '').slice(0, 20), rate: 1, pitch: 1 };
    }
    const chosen = memory.chooseSound({ ...voice, by: 'user' });
    memory.record('changed', `用户给你换了声音：${voice.speaker ? `${voice.speaker}（${voice.name.replace(/^local:/, '')}）` : voice.name}，你说的话从现在起用它念出来`);
    commit();
    broadcast({ type: 'sound', sound: chosen });
    return chosen;
  },
  'GET /api/proposals': () => selfcode.list('pending').concat(selfcode.list('testing')),
  async 'POST /api/proposals/decide'(body) {
    const id = String(body.id || '');
    if (!body.approve) {
      const p = selfcode.reject(id);
      memory.record('did', `改代码的申请用户没同意（${p.edits.map((e) => e.file).join('、')}）`);
      commit();
      broadcast({ type: 'proposal-done', proposal: p });
      return p;
    }
    if (running) throw Object.assign(new Error('她正在说话，等这一轮说完再批'), { status: 409 });
    broadcast({ type: 'proposal-testing', id });
    const p = await selfcode.apply(id);
    const files = p.edits.map((e) => e.file).join('、');
    memory.record('did', p.status === 'applied'
      ? `改代码的申请用户同意了，${p.result}，已经改上（${files}）${p.restart ? '，重启之后生效' : ''}`
      : `改代码的申请用户同意了，但没改上：${p.result}，原样退回了`);
    commit();
    broadcast({ type: 'proposal-done', proposal: p });
    if (p.status === 'applied' && p.restart) setTimeout(restartSelf, 500);
    return p;
  },
  async 'POST /api/speak'(body) {
    const s = body.sound || memory.sound.chosen;
    if (!s || (s.engine !== 'local' && s.engine !== 'edge')) throw Object.assign(new Error('这个声音不用服务器念'), { status: 400 });
    const file = await voicepack.speak(s, String(body.text || ''));
    return { url: `/api/audio/${file}` };
  },
  // 页面上的声音开关：开着就是用户想听她说话，不用再专门告诉她
  async 'POST /api/sound-switch'(body) {
    memory.soundListening = !!body.on;
    return { ok: true };
  },
  // 页面那边该念却没念出来：她会察觉到（同一个原因十分钟内只记一次）
  async 'POST /api/sound-failed'(body) {
    const reason = String(body.reason || '不知道为什么').slice(0, 200);
    const now = Date.now();
    if (unheard.reason !== reason || now - unheard.at > 10 * 60e3) {
      unheard = { reason, at: now };
      memory.record('did', `你刚才说的话没有念出来：${reason}`);
      selfcode.noteError('声音', reason);
      commit();
    }
    return { ok: true };
  },
  async 'POST /api/voices'(body) {
    return { count: sound.setAvailable(body.voices) };
  },
  'GET /api/history': () => history,
  async 'POST /api/config'(body) {
    // 先拿这套设置试一句，通了才存；不通就什么都不改
    if (body.test === true) {
      const candidate = await candidateConfig(body);
      if (!candidate.baseUrl || !candidate.model) throw Object.assign(new Error('请填写接口地址和模型'), { status: 400 });
      try { await complete({ cfg: candidate, system: '只回复 ok', messages: [{ role: 'user', content: 'ping' }], tools: [] }); }
      catch (err) { throw Object.assign(new Error(`测试没通过，没有保存：${err.message}`), { status: 400 }); }
    }
    const baseUrl = String(body.baseUrl || '').trim();
    const key = String(body.apiKey || '').trim();
    // 换了地址又没填新密钥时清空，避免把旧密钥发给另一家服务
    const apiKey = key || (baseUrl === config.baseUrl ? config.apiKey : '');
    config = { format: ['anthropic', 'deepseek', 'responses'].includes(body.format) ? body.format : 'openai', baseUrl, apiKey, model: String(body.model || '').trim(), deepModel: String(body.deepModel || '').trim().slice(0, 300), vision: config.vision, ...(config.paint ? { paint: config.paint } : {}) };
    await store(configFile(), config);
    return publicConfig();
  },
  async 'POST /api/config/vision'(body) {
    const baseUrl = String(body.baseUrl || '').trim();
    const key = String(body.apiKey || '').trim();
    const old = config.vision || {};
    const apiKey = key || (baseUrl === old.baseUrl ? old.apiKey : '');
    config = { ...config, vision: { format: ['anthropic', 'responses'].includes(body.format) ? body.format : 'openai', baseUrl, apiKey, model: String(body.model || '').trim() } };
    await store(configFile(), config);
    return publicConfig();
  },
  // 画图 API：地址留空就是不用（她就没有「用 AI 画图」）；test 为 true 时先真画一张小的，通了才存
  async 'POST /api/config/paint'(body) {
    const baseUrl = String(body.baseUrl || '').trim().replace(/\/+$/, '');
    const key = String(body.apiKey || '').trim();
    const model = String(body.model || '').trim().slice(0, 300);
    const size = PAINT_SIZE.test(String(body.size || '')) ? String(body.size) : '';
    const old = config.paint || {};
    if (!baseUrl) {
      const { paint: _gone, ...rest } = config; config = rest; await store(configFile(), config);
      return publicConfig();
    }
    if (!model) throw Object.assign(new Error('请填写画图模型'), { status: 400 });
    const apiKey = body.clearApiKey === true ? '' : key || (baseUrl === old.baseUrl ? old.apiKey : '') || '';
    const next = { format: 'openai', baseUrl, apiKey, model, ...(size ? { size } : {}) };
    if (body.test === true) {
      try { await require('./src/paint').paint(next, '一个红色的圆，白色背景'); }
      catch (err) { throw Object.assign(new Error(`测试没通过，没有保存：${err.message}`), { status: 400 }); }
    }
    config = { ...config, paint: next }; await store(configFile(), config);
    return publicConfig();
  },
  // 搜索 API：Tavily 的 Key。留空并 clear 就是不用；保存前先真搜一次，通了才存
  async 'POST /api/config/search'(body) {
    if (SEARCH_ENV) throw Object.assign(new Error('搜索 API 是在服务器环境变量 TAVILY_API_KEY 里设的，要改请改那里'), { status: 403 });
    if (!canEditSearch()) throw Object.assign(new Error('这里不能改搜索 API'), { status: 403 });
    if (body.clear === true) { await saveSearchKeys({ tavily: '' }); return publicConfig(); }
    const key = String(body.tavily || '').trim();
    if (!key) throw Object.assign(new Error('请填写 Tavily 的 API Key'), { status: 400 });
    if (!/^[\x21-\x7e]{8,200}$/.test(key)) throw Object.assign(new Error('API Key 格式不对'), { status: 400 });
    try { await require('./src/web').tavilySearch('天气', { key, max: 1 }); }
    catch (err) { throw Object.assign(new Error(`测试没通过，没有保存：${err.message}`), { status: 400 }); }
    await saveSearchKeys({ tavily: key });
    return publicConfig();
  },
  // 浏览器告诉她用户在哪个时区（Intl 的时区名）。变了才存
  async 'POST /api/zone'(body) {
    const name = String(body.zone || '');
    if (!zone.valid(name)) throw Object.assign(new Error('时区不对'), { status: 400 });
    if (name !== load(FILES.zone, {}).name) {
      zone.setZone(name);
      store(FILES.zone, { name, at: Date.now() });
    }
    return { zone: zone.getZone() };
  },
  async 'POST /api/image'(body) {
    const match = /^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/.exec(String(body.data || ''));
    if (!match) throw Object.assign(new Error('图片格式不对'), { status: 400 });
    const image = vision.save(Buffer.from(match[1], 'base64'), 'jpg', 'user');
    store(FILES.memory, memory);
    return { id: image.id };
  },
  // 上传一个文件（txt/md/pdf/docx）：取出文字存起来，发消息时带上它的 id
  async 'POST /api/file'(body) {
    const name = String(body.name || '').trim();
    const match = /^[A-Za-z0-9+/=]+$/.exec(String(body.data || ''));
    if (!name || !match) throw Object.assign(new Error('文件内容不对'), { status: 400 });
    try {
      const meta = await files.save(Buffer.from(match[0], 'base64'), name);
      // 在「资料」页直接放进资料库的：她知道多了一份资料（没发消息，不算对她说话）
      if (body.library === true) { memory.record('changed', `用户往你的资料库里放了一个文件《${meta.name}》（${meta.id}，${meta.chars} 字），要用时用 library 翻`); commit(); }
      return { id: meta.id, name: meta.name, chars: meta.chars, cut: meta.cut };
    } catch (err) { throw Object.assign(err, { status: err.status || 400 }); }
  },
  async 'POST /api/screenshot'() {
    const image = await vision.screenshot();
    store(FILES.memory, memory);
    return { id: image.id };
  },
  // 获取模型列表：用表单里正在填的那套（没填密钥且地址没变就用已存的密钥）
  async 'POST /api/models'(body) {
    const candidate = body && body.baseUrl ? await candidateConfig(body) : config;
    if (!candidate.baseUrl) throw Object.assign(new Error('请先填写接口地址'), { status: 400 });
    return { models: await listModels(candidate) };
  },
  async 'POST /api/test'() {
    const r = await complete({ cfg: config, system: '只回复 ok', messages: [{ role: 'user', content: 'ping' }], tools: [] });
    return { ok: true, reply: r.text.slice(0, 100) };
  },
  async 'POST /api/chat'(body) {
    const message = String(body.message || '').trim();
    const ids = Array.isArray(body.images) ? body.images.slice(0, MAX_IMAGES) : [];
    const quote = quoteOf(body.quote);
    const fileIds = Array.isArray(body.files) ? body.files.slice(0, MAX_FILES).map(String) : [];
    if (!message && !ids.length && !fileIds.length) throw Object.assign(new Error('消息不能为空'), { status: 400 });
    let images;
    let sent;
    try {
      images = ids.map((id) => vision.find(String(id)));
      sent = fileIds.map((id) => files.find(id));
    } catch (err) {
      throw Object.assign(err, { status: 400 });
    }
    if (!config.baseUrl || !config.model) throw Object.assign(new Error('请先填写 API 设置'), { status: 400 });
    if (running) throw Object.assign(new Error('上一轮还没结束'), { status: 409 });
    running = new AbortController();
    const startedAt = Date.now();
    const drawn = [];
    const madeNow = []; // 这一轮她做出来交给你的文件
    let herQuote = null; // 她回复时引用了哪一句
    let goSleep = false; // 它自己决定去睡：说完这句再睡
    try {
      await wake(); // 来消息就醒
      await stopTidy();
      await stopMuse();
      if (errand) await errand.promise.catch(() => {}); // 她正在做定好的事：做完再听你说
      setDoing('在想怎么回你');
      const reply = await runTurn({
        memory, cfg: config, message, images, files: sent, vision, history: talk(), signal: running.signal, quote,
        gear: [1, 2, 3].includes(Number(body.gear)) ? Number(body.gear) : 0, // 思考挡位，0 是自动
        work: body.work === true, // 工作：交一份完整的文档，不拆成一条条消息
        emit: (e) => {
          if (e.type === 'quote') { herQuote = e.quote; return; }
          if (e.type === 'made') madeNow.push(madeCard(e.file));
          if (!drawn.includes(e.id) && showsInChat(e)) drawn.push(e.id);
          broadcast(e);
        },
        save: commit,
        onSleep: () => { goSleep = true; },
      });
      const work = body.work === true && !!String(reply || '').trim();
      // 工作交的是一整份文档：原样留着（Markdown 也留着），不拆、不去格式
      const parts = work ? [String(reply).trim()] : splitReply(reply);
      const noReply = !parts.length; // 她选了已读不回
      history.push({ role: 'user', content: message, at: startedAt, ...(ids.length ? { images: ids } : {}), ...(sent.length ? { files: sent.map((f) => ({ id: f.id, name: f.name })) } : {}), ...(quote ? { quote } : {}), ...(noReply ? { leftOnRead: true } : {}), ...(body[VIA] ? { via: body[VIA] } : {}) });
      if (drawn.length) history.push({ role: 'assistant', content: '', images: drawn, at: Date.now() });
      if (madeNow.length) history.push({ role: 'assistant', content: '', made: madeNow, at: Date.now() });
      parts.forEach((part, i) => history.push({ role: 'assistant', content: part, at: Date.now(), ...(i === 0 && herQuote ? { quote: herQuote } : {}), ...(work ? { doc: true } : {}) }));
      trimHistory();
      store(FILES.history, history);
      needsWindDown = true;
      needsTidy = true;
      return { reply: parts.join('\n\n'), parts, ...(work ? { doc: true } : {}), ...(noReply ? { noReply: true } : {}), ...(herQuote && parts.length ? { quote: herQuote } : {}) };
    } finally {
      running = null;
      setDoing('');
      if (goSleep) stopMuse().then(() => startSleep());
    }
  },
  // 撤回上一条：聊天里换成“你撤回了一条消息”，原话回到输入框给你改。
  // 她看到过的就是看到过：经历里记着“用户撤回了一条消息”和那句话；她还在想的话，这一轮就停下
  async 'POST /api/recall'(body) {
    let interrupted = false;
    if (running) {
      interrupted = true;
      running.abort();
      await new Promise((resolve) => { const t = setInterval(() => { if (!running) { clearInterval(t); resolve(); } }, 50); });
    }
    let message = '';
    let images = [];
    let sentFiles = [];
    let quote = null;
    if (interrupted) {
      // 正在回的那条还没进聊天记录，原话在页面那边
      message = String(body.message || '').trim();
      images = Array.isArray(body.images) ? body.images.slice(0, MAX_IMAGES).map(String) : [];
      quote = quoteOf(body.quote);
      sentFiles = (Array.isArray(body.files) ? body.files.slice(0, MAX_FILES) : []).flatMap((id) => { try { const f = files.find(String(id)); return [{ id: f.id, name: f.name }]; } catch { return []; } });
    } else {
      const i = history.findLastIndex((m) => m.role === 'user');
      // 只能撤回最近那一条；撤回过之后，更早的就不能再撤了
      if (i < 0 || i < history.findLastIndex((m) => m.role === 'notice')) throw Object.assign(new Error('没有可以撤回的消息'), { status: 400 });
      ({ content: message = '', images = [], files: sentFiles = [], quote = null } = history[i]);
    }
    const at = Date.now();
    if (!interrupted) history.splice(history.findLastIndex((m) => m.role === 'user'), 1);
    history.push({ role: 'notice', content: '你撤回了一条消息', at });
    trimHistory();
    store(FILES.history, history);
    memory.record('unsent', `「${message.slice(0, 200)}」${images.length ? `（带 ${images.length} 张图片）` : ''}${sentFiles.length ? `（带文件${sentFiles.map((f) => `《${f.name}》`).join('')}）` : ''}${interrupted ? '，那时你还没回' : ''}`);
    commit();
    return { message, images, files: sentFiles, quote, interrupted };
  },
  async 'POST /api/stop'() {
    if (running) running.abort();
    return { ok: true };
  },
  // 不经过 AI，直接把文本种进规则。每行一条。
  async 'POST /api/plant'(body) {
    const parts = String(body.text || '').split(/\n+/).map((s) => s.trim()).filter(Boolean);
    if (!parts.length) throw Object.assign(new Error('内容不能为空'), { status: 400 });
    await wake();
    await stopMuse();
    for (const part of parts) memory.plant(part, body.keywords, { origin: 'user' });
    memory.endTurn();
    commit();
    return { planted: parts.length };
  },
  // 导入聊天记录：并进聊天栏；新的那些对话她当作经历过的记下来（按当时的时间，旧的照样褪色）
  async 'POST /api/history/import'(body) {
    const list = Array.isArray(body.messages) ? body.messages : Array.isArray(body) ? body : null;
    if (!list) throw Object.assign(new Error('不是聊天记录文件'), { status: 400 });
    if (running) throw Object.assign(new Error('她正在回话，等这句说完再导入'), { status: 409 });
    const clean = [];
    for (const m of list) {
      if (!m || !['user', 'assistant', 'notice'].includes(m.role)) continue;
      // 时间可以是毫秒时间戳，也可以是“2026-11-01 20:30”这样的日期时间（按服务器所在时区）
      const at = typeof m.at === 'string' && !/^\d+$/.test(m.at.trim()) ? Date.parse(m.at.trim().replace(' ', 'T')) : Number(m.at);
      const content = String(m.content || '').slice(0, 20000);
      if (!Number.isFinite(at) || at <= 0 || at > Date.now() + 60000) continue;
      const images = Array.isArray(m.images) ? m.images.map(String).filter((id) => { try { vision.find(id); return true; } catch { return false; } }) : [];
      const sentFiles = Array.isArray(m.files) ? m.files.flatMap((f) => { try { const x = files.find(String(f && f.id)); return [{ id: x.id, name: x.name }]; } catch { return []; } }) : [];
      if (!content && !images.length && !sentFiles.length) continue;
      const entry = { role: m.role, content, at, ...(images.length ? { images } : {}), ...(sentFiles.length ? { files: sentFiles } : {}) };
      for (const k of ['proactive', 'leftOnRead']) if (m[k]) entry[k] = true;
      const q = quoteOf(m.quote);
      if (q) entry.quote = q;
      clean.push(entry);
    }
    const seen = new Set(allHistory().map((m) => `${m.role}|${m.at}|${m.content}`)); // 已经有的（包括归档里的）跳过
    const fresh = clean.filter((m) => !seen.has(`${m.role}|${m.at}|${m.content}`)).sort((a, b) => a.at - b.at);
    const skipped = list.length - clean.length;
    if (!fresh.length) return { added: 0, remembered: 0, skipped };
    await wake();
    await stopMuse();
    // 一来一回记成一段经历，和平时聊天时记的一样
    let remembered = 0;
    let asked = [];
    const remember = (said) => {
      const q = asked.join(' ').trim(); const a = said.join(' ').trim();
      if (!q || !a) return;
      const cut = (x, n) => (x.length > n ? `${x.slice(0, n)}…` : x);
      memory.plant(`用户：${cut(q, 150)} ／ 我：${cut(a, 250)}`, [], { origin: 'talk', at: asked.at, past: true, emotion: null });
      remembered++;
    };
    let said = [];
    for (const m of fresh) {
      if (m.role === 'user') {
        if (said.length) { remember(said); asked = []; said = []; }
        if (!asked.length) asked.at = m.at;
        if (m.content) asked.push(m.content);
      } else if (m.role === 'assistant' && asked.length && m.content) said.push(m.content);
    }
    if (said.length) remember(said);
    memory.inferOrigins([...history, ...fresh].filter((m) => m.role === 'user').map((m) => m.content));
    memory.endTurn();
    history = [...history, ...fresh].sort((a, b) => a.at - b.at);
    trimHistory();
    store(FILES.history, history);
    commit();
    indexMeaning();
    return { added: fresh.length, remembered, skipped };
  },
  // 导入记忆备份：整份换掉她现在的记忆；换之前把现在的存一份
  async 'POST /api/import'(body) {
    if (!body || typeof body !== 'object' || Array.isArray(body) || typeof body.sources !== 'object' || !Array.isArray(body.tunnels)) {
      throw Object.assign(new Error('不是记忆备份文件（应该是“导出记忆”下载的那个）'), { status: 400 });
    }
    if (running) throw Object.assign(new Error('她正在回话，等这句说完再导入'), { status: 409 });
    await wake();
    await stopTidy();
    await stopMuse();
    let next;
    try { next = new Memory(body, { stream }); } catch (err) { throw Object.assign(new Error(`备份文件读不了：${err.message}`), { status: 400 }); }
    memory = next;
    applyBody();
    checkPresence();
    commit();
    indexMeaning();
    return { ok: true, sources: Object.keys(memory.sources).length, backup: 'mem.prev' };
  },
  async 'POST /api/reset'() {
    if (running) throw Object.assign(new Error('AI 正在运行'), { status: 409 });
    await wake();
    await stopTidy();
    await stopMuse();
    needsWindDown = false;
    stream.reset();
    await store(FILES.streamReset, { at: Date.now() });
    vision.clear();
    memory = new Memory({}, { stream });
    applyBody();
    checkPresence();
    history = [];
    archivedHistory = [];
    await store(FILES.archiveReset, { at: Date.now() });
    store(FILES.history, history);
    commit();
    return { ok: true };
  },
};

const server = http.createServer(async (req, res) => {
  if (!allowed(req)) return send(res, 403, { error: '只接受本机页面的请求' });
  const url = new URL(req.url, 'http://localhost');
  try {
    if (url.pathname === '/api/events') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
      res.write(': connected\n\n');
      clients.add(res);
      checkPresence();
      req.on('close', () => {
        clients.delete(res);
        checkPresence();
      });
      return undefined;
    }
    const audio = url.pathname.match(/^\/api\/audio\/([0-9a-f]{16}\.(?:wav|mp3))$/);
    if (audio && req.method === 'GET') {
      const p = voicepack.audioFile(audio[1]);
      if (!p) return send(res, 404, { error: '没有这段声音' });
      res.writeHead(200, { 'content-type': p.endsWith('.mp3') ? 'audio/mpeg' : 'audio/wav', 'x-content-type-options': 'nosniff', 'cache-control': 'max-age=86400' });
      return res.end(fs.readFileSync(p));
    }
    const output = url.pathname.match(/^\/api\/made\/(out-\d+)$/);
    if (output && req.method === 'GET') {
      let found;
      try { found = made.fileOf(output[1]); } catch { return send(res, 404, { error: '没有这个文件' }); }
      if (!fs.existsSync(found.path)) return send(res, 404, { error: '这个文件已经不在了' });
      const ascii = found.name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
      res.writeHead(200, {
        'content-type': found.mime, 'x-content-type-options': 'nosniff',
        'content-disposition': `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(found.name)}`,
        'content-security-policy': "default-src 'none'; sandbox",
      });
      return res.end(fs.readFileSync(found.path));
    }
    const picture = url.pathname.match(IMAGE_ROUTE);
    if (picture && req.method === 'GET') {
      try {
        const found = vision.fileOf(picture[1]);
        // 就算有人直接打开这张图，里面也什么都执行不了
        res.writeHead(200, { 'content-type': found.mime, 'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox" });
        return res.end(fs.readFileSync(found.path));
      } catch {
        return send(res, 404, { error: '没有这张图' });
      }
    }
    // 导出：下载完整记忆 JSON
    if (req.method === 'GET' && url.pathname === '/api/export') {
      const stamp = zone.dayOf(Date.now());
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'content-disposition': `attachment; filename="memory-${stamp}.json"` });
      return res.end(structuredJSON(memory));
    }
    if (req.method === 'GET' && url.pathname === '/api/history/export') {
      const stamp = zone.dayOf(Date.now());
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'content-disposition': `attachment; filename="chat-${stamp}.json"` });
      return res.end(JSON.stringify({ kind: '虚穹枢-聊天记录', version: 1, exportedAt: Date.now(), messages: allHistory() }, null, 1));
    }
    const detail = url.pathname.match(/^\/api\/source\/([\w-]+)$/);
    if (detail && req.method === 'GET') {
      const source = memory.sourceDetail(detail[1]);
      return source ? send(res, 200, source) : send(res, 404, { error: '不存在' });
    }
    const route = routes[`${req.method} ${url.pathname}`];
    if (route) return send(res, 200, await route(req.method === 'POST' ? await readBody(req) : {}, req));
    if (url.pathname.startsWith('/api/')) return send(res, 404, { error: '没有这个接口' });

    const file = path.join(PUBLIC, url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname));
    if (file !== PUBLIC && !file.startsWith(PUBLIC + path.sep)) return send(res, 403, { error: '禁止访问' });
    fs.readFile(file, (err, data) => {
      if (err) return send(res, 404, { error: '没有这个文件' });
      res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream' });
      res.end(data);
    });
  } catch (err) {
    if (!err.status || err.status >= 500) selfcode.noteError(url.pathname, err.message);
    send(res, err.status || 500, { error: err.message });
  }
  return undefined;
});

function listen(port, attemptsLeft) {
  server.once('error', (err) => {
    if (err.code === 'EADDRINUSE' && attemptsLeft > 0) listen(port + 1, attemptsLeft - 1);
    else throw err;
  });
  server.listen(port, '127.0.0.1', () => {
    const address = `http://localhost:${server.address().port}`;
    console.log(`记忆框架已启动：${address}`);
    if (process.argv.includes('--open')) exec(`start "" "${address}"`);
  });
}
if (process.env.MIND_SOCKET) server.listen(process.env.MIND_SOCKET, () => console.log('MIND_SOCKET_READY'));
else listen(Number(process.env.PORT) || 7788, 10);
// 多会话：会话中心没了（被关掉、崩了），她也存好就走，不留在后台没人管
if (HUB_TOKEN) {
  const hub = process.ppid;
  setInterval(() => {
    try { process.kill(hub, 0); } catch { process.emit('SIGTERM'); }
  }, 5000).unref();
}
// 被要求退出时（关掉启动窗口、按 Ctrl+C、关机）先把记忆存好
for (const sig of ['SIGTERM', 'SIGINT', 'SIGHUP']) { // SIGHUP：Windows 上直接关掉命令行窗口
  process.once(sig, () => {
    setTimeout(() => process.exit(0), 5000).unref();
    stopMuse().catch(() => {}).finally(async () => {
      await Promise.allSettled([memoryStore.save(memory), historyStore.save(history), batchLog.flush()]);
      process.exit(0);
    });
  });
}
}

boot().catch((error) => { console.error(`启动失败：${error.message}`); process.exit(1); });
