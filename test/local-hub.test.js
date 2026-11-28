'use strict';
// 本机版入口（start.js）：会话名单、切换、暂停页、拒绝跨站请求；每个她的记忆分开。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

test('local hub: sessions, switching, separate memories, paused page, cross-site refusal', { timeout: 120e3 }, async () => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'gm-hub-'));
  const port = 17000 + Math.floor(Math.random() * 2000);
  const child = spawn(process.execPath, ['start.js', '--no-open', '--port', String(port), '--data', data], {
    cwd: ROOT, env: { ...process.env, VISION_LOCAL: '0' }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '';
  child.stdout.on('data', (c) => { out += c; });
  child.stderr.on('data', (c) => { out += c; });
  try {
    for (let i = 0; i < 600 && !/已启动：http:\/\/localhost:(\d+)/.test(out); i++) await wait(100);
    const base = `http://localhost:${/已启动：http:\/\/localhost:(\d+)/.exec(out)?.[1]}`;
    assert.ok(!base.endsWith('undefined'), out);
    let cookie = '';
    const call = async (route, body, headers = {}) => {
      const res = await fetch(base + route, {
        method: body === undefined ? 'GET' : 'POST',
        headers: { ...(cookie ? { cookie } : {}), ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const set = res.headers.get('set-cookie');
      if (set) cookie = set.split(';')[0];
      const text = await res.text();
      let json; try { json = JSON.parse(text); } catch { /* 页面 */ }
      return { status: res.status, json, text };
    };

    const first = await call('/hub/sessions');
    assert.deepEqual(first.json.sessions.map((s) => [s.id, s.current, s.main]), [['local', true, true]]);

    // 别的网站发来的请求一律拒绝
    assert.equal((await call('/hub/sessions', { name: 'x' }, { origin: 'http://evil.example' })).status, 403);
    assert.equal((await fetch(`${base}/api/plant`, { method: 'POST', headers: { 'content-type': 'text/plain' }, body: '{}' })).status, 403);

    await call('/api/plant', { text: '第一个她记得的事' });
    const made = await call('/hub/sessions', { name: '小二' });
    assert.equal(made.status, 200);
    assert.deepEqual(made.json.sessions.map((s) => [s.id, s.name, s.current]), [['local', '', false], ['locala2', '小二', true]]);
    assert.equal((await call('/api/ui')).json.name, '小二');
    const graph2 = (await call('/api/graph')).json;
    assert.equal(JSON.stringify(graph2).includes('第一个她记得的事'), false, '新的她不该有第一个她的记忆');

    await call('/hub/switch', { id: 'local' });
    assert.equal(JSON.stringify((await call('/api/graph')).json).includes('第一个她记得的事'), true);

    assert.equal((await call('/hub/delete', { id: 'local' })).status, 400);
    await call('/hub/pause', { id: 'locala2' });
    await call('/hub/pause', { id: 'local' });
    const home = await call('/');
    assert.match(home.text, /她暂停着/);
    assert.equal((await call('/api/graph')).status, 409);
    await call('/hub/resume', { id: 'local' });
    assert.equal((await call('/hub/delete', { id: 'locala2' })).json.sessions.length, 1);
  } finally {
    child.kill('SIGTERM');
    await Promise.race([new Promise((r) => child.once('exit', r)), wait(15000)]);
    await wait(process.platform === 'win32' ? 21000 : 1000); // Windows 上是硬关：她和数据库自己发现后退出
    fs.rmSync(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 1000 });
  }
});
