'use strict';
// 模型在正文里写的工具调用（DeepSeek 的 DSML 标记）、以及原生的 tool_calls，都只认这一轮真给了它的工具。
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { leakedCalls, complete } = require('../src/llm');

const D = (s) => s.replace(/\{/g, '<｜DSML｜').replace(/\}/g, '</｜DSML｜');
const block = (name, params = '') => D(`{function_calls>{invoke name="${name}">${params}}invoke>}function_calls>`);

test('DSML：名单外的工具名丢掉、标记从正文里拿掉；名单里的照常解析；危险的参数名不收', () => {
  const text = `好的${block('screenshot')}${block('recall', D('{parameter name="q" string="true">猫}parameter>{parameter name="__proto__">{"x":1}}parameter>'))}`;
  const r = leakedCalls(text, ['recall', 'jot']);
  assert.deepEqual(r.calls.map((c) => c.name), ['recall']);
  assert.equal(r.calls[0].args.q, '猫');
  assert.equal(Object.getPrototypeOf(r.calls[0].args), Object.prototype);
  assert.deepEqual(r.dropped, ['screenshot']);
  assert.equal(r.text, '好的');
  // 全是名单外的：一个都不当真，但正文里也不留标记
  const none = leakedCalls(`嗯${block('run_shell')}`, ['recall']);
  assert.deepEqual(none.calls, []);
  assert.equal(none.text, '嗯');
  // 不给名单（老用法）照旧
  assert.equal(leakedCalls(block('anything')).calls[0].name, 'anything');
});

function fakeModel(message) {
  return new Promise((resolve) => {
    const s = http.createServer((req, res) => { req.resume(); req.on('end', () => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ choices: [{ message }], usage: {} })); }); });
    s.listen(0, '127.0.0.1', () => resolve({ url: `http://127.0.0.1:${s.address().port}/v1`, close: () => new Promise((r) => s.close(r)) }));
  });
}
const tools = [{ name: 'recall', description: '回想', parameters: { type: 'object', properties: {} } }];

test('调模型：正文里写了没给它的工具，不当成工具调用', async () => {
  const m = await fakeModel({ role: 'assistant', content: `我截个图${block('screenshot')}` });
  try {
    const res = await complete({ cfg: { format: 'openai', baseUrl: m.url, apiKey: 'k', model: 'm' }, system: 's', messages: [{ role: 'user', content: 'hi' }], tools });
    assert.deepEqual(res.calls, []);
    assert.equal(res.text, '我截个图');
    assert.ok(!res.assistant.tool_calls);
  } finally { await m.close(); }
});

test('调模型：原生 tool_calls 里名单外的工具标成 notOffered（执行那边不跑，回“没有这个工具”）', async () => {
  const m = await fakeModel({ role: 'assistant', content: '', tool_calls: [
    { id: 'a', type: 'function', function: { name: 'recall', arguments: '{}' } },
    { id: 'b', type: 'function', function: { name: 'screenshot', arguments: '{}' } },
  ] });
  try {
    const res = await complete({ cfg: { format: 'openai', baseUrl: m.url, apiKey: 'k', model: 'm' }, system: 's', messages: [{ role: 'user', content: 'hi' }], tools });
    assert.deepEqual(res.calls.map((c) => [c.name, !!c.notOffered]), [['recall', false], ['screenshot', true]]);
  } finally { await m.close(); }
});

test('执行工具：notOffered 的调用不执行，回错误结果（和调用一一对上）', async () => {
  const src = require('node:fs').readFileSync(require.resolve('../src/agent.js'), 'utf8');
  const at = src.indexOf('async function runCalls');
  const body = src.slice(at, src.indexOf('\n}\n', at));
  assert.ok(/if \(call\.notOffered\) throw new Error/.test(body), 'runCalls 要先挡掉 notOffered');
  const musing = require('node:fs').readFileSync(require.resolve('../src/musing.js'), 'utf8');
  assert.ok(/if \(call\.notOffered\) throw new Error/.test(musing));
});
