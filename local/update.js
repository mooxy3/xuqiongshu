// 本机版的“在线更新”：到 GitHub 上看有没有新版本，有就下载那一版的源码包，换掉程序文件，然后重启。
//   - 只换程序：data/（她的记忆、聊天、设置）、.git/、setup.js 装的模型和依赖都不碰
//   - 换掉的旧文件先备份到 data/update/backup-<旧版本>/，出了问题可以拷回去
//   - 只从固定的仓库 mooxy3/xuqiongshu 下载，走 https；不需要登录，也不需要密钥
// 发新版的约定：GitHub 上发一个 Release，标签是 v<package.json 里的版本号>，说明写在 Release 正文里。
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const https = require('node:https');

const REPO = 'mooxy3/xuqiongshu';
const UA = 'xuqiongshu-updater';
// 这些目录或文件是你自己的或装出来的，更新时不动
const KEEP = [/^data\//, /^\.git\//, /^node_modules\//, /^tools\/vision\/models\//, /^tools\/embed\/(node_modules|models)\//, /^\.env/];

function currentVersion(root) {
  return JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;
}
/** 版本号比大小：'2.3.16' > '2.3.9' */
function newer(a, b) {
  const pa = String(a).replace(/^v/, '').split('.').map((n) => parseInt(n, 10) || 0);
  const pb = String(b).replace(/^v/, '').split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0);
  }
  return false;
}

/** GET 一个 https 地址（跟着跳转走），拿回整个内容 */
function get(url, { json = false, max = 200 * 1024 * 1024, hops = 5 } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    if (u.protocol !== 'https:') return reject(new Error('只走 https'));
    const req = https.get(u, { headers: { 'user-agent': UA, accept: json ? 'application/vnd.github+json' : '*/*' }, timeout: 30000 }, (res) => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location && hops > 0) {
        res.resume();
        return resolve(get(new URL(res.headers.location, u).href, { json, max, hops: hops - 1 }));
      }
      if (res.statusCode === 404) { res.resume(); return reject(new Error('GitHub 上还没有发布过版本')); }
      if (res.statusCode === 403) { res.resume(); return reject(new Error('GitHub 暂时不让查（每小时次数有限），过一会儿再试')); }
      if (res.statusCode !== 200) { res.resume(); return reject(new Error(`GitHub 返回 ${res.statusCode}`)); }
      const chunks = [];
      let size = 0;
      res.on('data', (c) => { size += c.length; if (size > max) req.destroy(new Error('文件太大')); else chunks.push(c); });
      res.on('end', () => {
        const buf = Buffer.concat(chunks);
        if (!json) return resolve(buf);
        try { resolve(JSON.parse(buf.toString('utf8'))); } catch { reject(new Error('GitHub 返回的不是 JSON')); }
      });
      res.on('error', reject);
      return undefined;
    });
    req.on('timeout', () => req.destroy(new Error('连 GitHub 超时了，检查一下网络')));
    req.on('error', (err) => reject(err.code === 'ENOTFOUND' || err.code === 'EAI_AGAIN' ? new Error('连不上 GitHub，检查一下网络') : err));
    return undefined;
  });
}

let cached = null; // { at, value }
/** 看看 GitHub 上最新的版本 */
async function check(root, { force = false } = {}) {
  const current = currentVersion(root);
  if (!force && cached && Date.now() - cached.at < 10 * 60 * 1000) return { ...cached.value, current, available: newer(cached.value.latest, current) };
  // 现在发的都是 Beta（GitHub 上标成预发布），releases/latest 不算预发布，所以自己在最近几个里挑版本号最大的
  const list = await get(`https://api.github.com/repos/${REPO}/releases?per_page=20`, { json: true, max: 4 * 1024 * 1024 });
  const ok = (Array.isArray(list) ? list : []).filter((x) => !x.draft && /^v?\d+(\.\d+)*$/.test(String(x.tag_name || '')));
  if (!ok.length) throw new Error('GitHub 上还没有发布过版本');
  const r = ok.reduce((best, x) => (newer(x.tag_name, best.tag_name) ? x : best));
  const value = {
    latest: String(r.tag_name || '').replace(/^v/, ''),
    tag: String(r.tag_name || ''),
    name: String(r.name || r.tag_name || ''),
    notes: String(r.body || '').slice(0, 20000),
    publishedAt: r.published_at || null,
    page: r.html_url || `https://github.com/${REPO}/releases`,
  };
  cached = { at: Date.now(), value };
  return { ...value, current, available: newer(value.latest, current) };
}

/** 读 tar（GitHub 给的 .tar.gz 解压后）：只取普通文件和目录，路径去掉最外层那个文件夹 */
function untar(buf) {
  const files = [];
  let pax = null;
  let off = 0;
  const str = (b, s, n) => { const x = b.subarray(s, s + n); const z = x.indexOf(0); return x.subarray(0, z < 0 ? n : z).toString('utf8'); };
  while (off + 512 <= buf.length) {
    const h = buf.subarray(off, off + 512);
    if (h.every((b) => b === 0)) break;
    let name = str(h, 0, 100);
    const size = parseInt(str(h, 124, 12).trim() || '0', 8);
    const type = String.fromCharCode(h[156] || 48);
    const prefix = str(h, 345, 155);
    if (prefix) name = `${prefix}/${name}`;
    const body = buf.subarray(off + 512, off + 512 + size);
    off += 512 + Math.ceil(size / 512) * 512;
    if (type === 'x') { // 下一条的扩展头：长路径在这里
      pax = {};
      for (const line of body.toString('utf8').split('\n')) { const m = line.match(/^\d+ ([^=]+)=(.*)$/); if (m) pax[m[1]] = m[2]; }
      continue;
    }
    if (type === 'g') continue; // 整包的说明（GitHub 放的是提交号）
    if (pax && pax.path) name = pax.path;
    pax = null;
    if (type !== '0' && type !== '\0' && type !== '5') continue; // 链接之类的一律不要
    const rel = name.split('/').slice(1).join('/').replace(/\/+$/, '');
    if (!rel) continue;
    if (rel.split('/').some((p) => p === '..' || p === '') || path.isAbsolute(rel) || /^[a-z]:/i.test(rel)) throw new Error(`包里有不安全的路径：${name}`);
    if (type === '5') continue;
    files.push({ path: rel, data: Buffer.from(body) });
  }
  return files;
}

/** 下载 tag 那一版，换掉程序文件。返回换了几个文件、备份在哪 */
async function apply(root, dataDir, tag, onStep = () => {}) {
  if (!/^v?\d+(\.\d+)*$/.test(tag)) throw new Error('版本标签不对');
  const from = currentVersion(root);
  onStep(`下载 ${tag}`);
  const gz = await get(`https://codeload.github.com/${REPO}/tar.gz/refs/tags/${encodeURIComponent(tag)}`);
  onStep('解压');
  const files = untar(zlib.gunzipSync(gz)).filter((f) => !KEEP.some((re) => re.test(f.path)));
  const pkg = files.find((f) => f.path === 'package.json');
  if (!pkg || !files.some((f) => f.path === 'start.js') || !files.some((f) => f.path === 'server.js')) throw new Error('下载的包不完整，没换任何文件');
  const to = JSON.parse(pkg.data.toString('utf8')).version;
  if (to !== tag.replace(/^v/, '')) throw new Error(`包里的版本是 ${to}，和 ${tag} 对不上，没换任何文件`);

  onStep('备份旧文件');
  const backup = path.join(dataDir, 'update', `backup-${from}`);
  let changed = 0;
  const plan = [];
  for (const f of files) {
    const dest = path.join(root, f.path);
    let old = null;
    try { old = fs.readFileSync(dest); } catch { /* 新文件 */ }
    if (old && old.equals(f.data)) continue;
    plan.push({ f, dest, old });
  }
  for (const { f, old } of plan) {
    if (!old) continue;
    const b = path.join(backup, f.path);
    fs.mkdirSync(path.dirname(b), { recursive: true });
    fs.writeFileSync(b, old);
  }
  onStep('换文件');
  // 先写到旁边的临时文件再改名，一个文件不会只写一半
  for (const { f, dest } of plan) {
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    const tmp = `${dest}.update-tmp`;
    fs.writeFileSync(tmp, f.data);
    fs.renameSync(tmp, dest);
    changed++;
  }
  fs.mkdirSync(path.join(dataDir, 'update'), { recursive: true });
  fs.writeFileSync(path.join(dataDir, 'update', 'last.json'), JSON.stringify({ from, to, at: new Date().toISOString(), changed, backup }, null, 1));
  cached = null;
  return { from, to, changed, backup };
}

module.exports = { check, apply, untar, newer, currentVersion, REPO };
