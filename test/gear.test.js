'use strict';
// 思考挡位：自动按“先看懂这句话”的判断选挡；超频先反驳草稿、可换更强的模型；手动正常不多想
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { Memory } = require('../src/memory');
const { runTurn } = require('../src/agent');

function mock(depth) {
  const seen = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      const body = JSON.parse(raw);
      const tools = (body.tools || []).map((t) => t.function.name);
      res.setHeader('content-type', 'application/json');
      if (tools.includes('judge')) {
        seen.push({ kind: 'judge', model: body.model });
        return res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: null, tool_calls: [{ id: 'j', type: 'function', function: { name: 'judge', arguments: JSON.stringify({ depth }) } }] } }] }));
      }
      const text = JSON.stringify(body.messages);
      const critiqued = text.includes('自己挑刺');
      seen.push({ kind: 'chat', model: body.model, critiqued, deep: text.includes('深思'), super: text.includes('超频') });
      return res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: critiqued ? '改好的回答' : '草稿' } }] }));
    });
  });
  return new Promise((r) => server.listen(0, '127.0.0.1', () => r({ server, seen, cfg: { format: 'openai', baseUrl: `http://127.0.0.1:${server.address().port}`, apiKey: '', model: 'base', deepModel: 'strong' } })));
}
const turn = (cfg, gear, events) => runTurn({ memory: new Memory(), cfg, message: '帮我把这两个方案从成本和风险上比较一下', history: [], emit: (e) => events.push(e), save() {}, signal: new AbortController().signal, gear });

test('自动：判断要全力想就进超频，先反驳草稿，换成更强的模型', async () => {
  const { server, seen, cfg } = await mock('super');
  const events = [];
  const reply = await turn(cfg, 0, events);
  server.close();
  assert.equal(reply, '改好的回答');
  assert.deepEqual(events.find((e) => e.type === 'gear'), { type: 'gear', level: 'super', auto: true, model: 'strong' });
  const chats = seen.filter((s) => s.kind === 'chat');
  assert.equal(chats.length, 2, '草稿一次、自查后一次');
  assert.ok(chats.every((c) => c.model === 'strong' && c.super));
  assert.equal(seen.find((s) => s.kind === 'judge').model, 'base', '先看懂这句话还是用平常的模型');
});

test('手动正常：不自查、不换模型，也不加深思提示', async () => {
  const { server, seen, cfg } = await mock('super');
  const events = [];
  const reply = await turn(cfg, 1, events);
  server.close();
  assert.equal(reply, '草稿');
  assert.deepEqual(events.find((e) => e.type === 'gear'), { type: 'gear', level: 'quick', auto: false });
  const chats = seen.filter((s) => s.kind === 'chat');
  assert.equal(chats.length, 1);
  assert.ok(!chats[0].critiqued && !chats[0].deep && !chats[0].super && chats[0].model === 'base');
});

test('手动深思：带上深思的提示，用平常的模型，不自查', async () => {
  const { server, seen, cfg } = await mock('quick');
  const events = [];
  await turn(cfg, 2, events);
  server.close();
  const chats = seen.filter((s) => s.kind === 'chat');
  assert.equal(events.find((e) => e.type === 'gear').level, 'deep');
  assert.ok(chats.length === 1 && chats[0].deep && chats[0].model === 'base');
});

test('工作：带上交文档的要求，回复原样返回（Markdown 和空行都留着）', async () => {
  const doc = '# 方案对比\n\n| 项 | A | B |\n|---|---|---|\n| 成本 | 低 | 高 |\n\n**结论**：选 A';
  const seen = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      const body = JSON.parse(raw);
      res.setHeader('content-type', 'application/json');
      if ((body.tools || []).some((t) => t.function.name === 'judge')) return res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: null, tool_calls: [{ id: 'j', type: 'function', function: { name: 'judge', arguments: '{"depth":"quick"}' } }] } }] }));
      seen.push(JSON.stringify(body.messages).includes('对方打开了「工作」'));
      return res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: doc } }] }));
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const cfg = { format: 'openai', baseUrl: `http://127.0.0.1:${server.address().port}`, apiKey: '', model: 'base' };
  const events = [];
  const reply = await runTurn({ memory: new Memory(), cfg, message: '把这两个方案整理成一份对比', history: [], emit: (e) => events.push(e), save() {}, signal: new AbortController().signal, work: true });
  server.close();
  assert.equal(reply, doc);
  assert.deepEqual(seen, [true]);
  assert.equal(events.find((e) => e.type === 'gear').work, true);
});

test('DeepSeek 的思考模式：平常关掉，深思、超频、工作才开；别家不加这个参数', async () => {
  const sent = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      const body = JSON.parse(raw);
      const tools = (body.tools || []).map((t) => t.function.name);
      res.setHeader('content-type', 'application/json');
      if (tools.includes('judge')) {
        sent.push({ kind: 'judge', thinking: body.thinking });
        return res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: null, tool_calls: [{ id: 'j', type: 'function', function: { name: 'judge', arguments: '{"depth":"quick"}' } }] } }] }));
      }
      sent.push({ kind: 'chat', thinking: body.thinking });
      res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: '好' } }] }));
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const go = (cfg, extra) => runTurn({ memory: new Memory(), cfg, message: '你好', history: [], emit() {}, save() {}, signal: new AbortController().signal, ...extra });
  const ds = { format: 'deepseek', baseUrl: base, apiKey: '', model: 'deepseek-flash' };
  const last = () => sent.filter((s) => s.kind === 'chat').at(-1).thinking;
  await go(ds, { gear: 1 });
  assert.deepEqual(last(), { type: 'disabled' }, '正常挡：关');
  assert.ok(sent.filter((s) => s.kind === 'judge').every((s) => !s.thinking || s.thinking.type === 'disabled'), '后台的判断也不开');
  await go(ds, { gear: 2 });
  assert.deepEqual(last(), { type: 'enabled' }, '深思：开');
  await go(ds, { gear: 1, work: true });
  assert.deepEqual(last(), { type: 'enabled' }, '工作：开');
  await go({ ...ds, format: 'openai' }, { gear: 2 });
  assert.equal(last(), undefined, '不是 DeepSeek 就不加');
  server.close();
  const { isDeepSeek } = require('../src/llm');
  assert.ok(isDeepSeek({ format: 'openai', baseUrl: 'https://api.deepseek.com/v1' }));
  assert.ok(!isDeepSeek({ format: 'openai', baseUrl: 'https://notdeepseek.com/v1' }));
});

test('DeepSeek 把工具调用写进正文的标记：当成真的工具调用，正文里不留标记；没给工具就原样不动', async () => {
  const leak = '\n\n<｜｜DSML｜｜ calls>\n<｜｜DSML｜｜ invoke name="recall">\n<｜｜DSML｜｜ parameter name="query" string="true">吉他 保养</｜｜DSML｜｜ parameter>\n<｜｜DSML｜｜ parameter name="related" string="false">["Rhythm Central"]</｜｜DSML｜｜ parameter>\n</｜｜DSML｜｜ invoke>\n</｜｜DSML｜｜ calls>';
  const server = http.createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: leak } }] }));
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { complete } = require('../src/llm');
  const cfg = { format: 'deepseek', baseUrl: `http://127.0.0.1:${server.address().port}`, apiKey: '', model: 'deepseek-flash' };
  const tools = [{ name: 'recall', description: '', parameters: { type: 'object', properties: {} } }];
  const r = await complete({ cfg, system: 's', messages: [{ role: 'user', content: 'q' }], tools, signal: new AbortController().signal });
  assert.equal(r.text, '');
  assert.deepEqual(r.calls.map((c) => [c.name, c.args]), [['recall', { query: '吉他 保养', related: ['Rhythm Central'] }]]);
  assert.equal(r.assistant.tool_calls[0].id, r.calls[0].id, '历史里的工具调用和结果对得上');
  const plain = await complete({ cfg, system: 's', messages: [{ role: 'user', content: 'q' }], tools: [], signal: new AbortController().signal });
  server.close();
  assert.equal(plain.text, leak, '没给工具时不去猜');
});
