// 模型接入：OpenAI 兼容格式（/chat/completions）、OpenAI Responses（/responses）、Anthropic 格式，只用 Node 自带的 fetch。
'use strict';


const trim = (u) => String(u || '').trim().replace(/\/+$/, '');

function endpoint(cfg, kind) {
  const base = trim(cfg.baseUrl);
  if (cfg.format === 'anthropic') {
    const root = base.replace(/\/v1\/messages$/, '').replace(/\/v1$/, '');
    return `${root}/v1/${kind === 'models' ? 'models' : 'messages'}`;
  }
  const root = base.replace(/\/(chat\/completions|responses)$/, '');
  if (kind === 'models') return `${root}/models`;
  return `${root}/${cfg.format === 'responses' ? 'responses' : 'chat/completions'}`;
}

function headers(cfg) {
  const h = { 'content-type': 'application/json' };
  if (cfg.format === 'anthropic') {
    h['anthropic-version'] = '2023-06-01';
    if (cfg.apiKey) h['x-api-key'] = cfg.apiKey;
  } else if (cfg.apiKey) {
    h.authorization = `Bearer ${cfg.apiKey}`;
  }
  return h;
}

function redact(value, secret) {
  let text = String(value || '');
  if (!secret) return text;
  for (const token of new Set([String(secret), encodeURIComponent(String(secret))])) {
    if (token) text = text.split(token).join('[已隐藏密钥]');
  }
  return text;
}

async function call(url, options, signal, secret = '') {
  const timeout = AbortSignal.timeout(180000);
  let res;
  try {
    res = await fetch(url, { ...options, signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
  } catch (err) {
    if (signal && signal.aborted) throw new Error('已停止');
    const why = (err.cause && (err.cause.code || err.cause.message)) || err.message;
    throw new Error(`连不上 ${redact(url, secret)}（${redact(why, secret)}）。请检查地址和网络；如果需要代理才能访问，请确认代理已开启。`);
  }
  const raw = await res.text();
  if (!res.ok) throw new Error(`模型接口返回 ${res.status}：${redact(raw, secret).slice(0, 400)}`);
  try {
    return JSON.parse(raw);
  } catch {
    throw new Error(`模型接口返回的不是 JSON：${redact(raw, secret).slice(0, 200)}`);
  }
}

function parseArgs(raw) {
  try {
    return { args: JSON.parse(raw || '{}') };
  } catch {
    return { args: {}, parseError: true };
  }
}

// 每次调用用了多少 token：输入、其中命中缓存的、输出。server 接上一个记账的地方
let usageSink = null;
const onUsage = (fn) => { usageSink = fn; };
function noteUsage(purpose, cfg, u) {
  if (!usageSink || !u) return;
  const input = u.input_tokens != null ? u.input_tokens + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0) : u.prompt_tokens || 0;
  const cached = u.cache_read_input_tokens ?? u.prompt_cache_hit_tokens ?? (u.prompt_tokens_details && u.prompt_tokens_details.cached_tokens) ?? (u.input_tokens_details && u.input_tokens_details.cached_tokens) ?? 0;
  const output = u.output_tokens ?? u.completion_tokens ?? 0;
  try { usageSink({ at: Date.now(), purpose, model: cfg.model, input, cached, output }); } catch { /* 记账失败不影响对话 */ }
}

/**
 * 把“此刻的状态”接在对话最后，而不是放进开头的系统提示。
 * 开头不变，接口的前缀缓存才能命中；状态每一步都是最新的。
 */
function withState(cfg, messages, state) {
  const text = String(state || '').trim();
  if (!text) return messages;
  const out = messages.slice();
  const last = out[out.length - 1];
  if (last && (last.role === 'user' || (last.role === 'tool' && typeof last.content === 'string'))) {
    if (typeof last.content === 'string') out[out.length - 1] = { ...last, content: `${last.content}\n\n${text}` };
    else if (Array.isArray(last.content)) out[out.length - 1] = { ...last, content: [...last.content, { type: 'text', text }] };
    else out.push({ role: 'user', content: text });
  } else {
    out.push({ role: 'user', content: text });
  }
  return out;
}

/** 调一步模型。assistant 消息原样保留进历史（思考内容、签名等都不能改动）。 */
let world = null; // 发给模型前，把内部说法换成她的说法（server 接上）
const setWorld = (fn) => { world = fn; };
async function complete({ cfg, system, messages, tools = [], signal, purpose = 'other' }) {
  if (world) ({ system, messages, tools } = world({ system, messages, tools }));
  if (cfg.format === 'anthropic') {
    const body = { model: cfg.model, max_tokens: 16000, system, messages };
    if (tools.length) {
      body.tools = tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.parameters }));
    }
    const data = await call(endpoint(cfg), { method: 'POST', headers: headers(cfg), body: JSON.stringify(body) }, signal, cfg.apiKey);
    noteUsage(purpose, cfg, data.usage);
    if (data.stop_reason === 'refusal') throw new Error('模型拒绝了这次请求');
    const content = data.content || [];
    return {
      text: content.filter((b) => b.type === 'text').map((b) => b.text).join(''),
      calls: content.filter((b) => b.type === 'tool_use').map((b) => ({ id: b.id, name: b.name, args: b.input || {} })),
      assistant: { role: 'assistant', content },
    };
  }
  if (cfg.format === 'responses') return completeResponses({ cfg, system, messages, tools, signal, purpose });
  const body = { model: cfg.model, messages: [{ role: 'system', content: system }, ...messages] };
  if (tools.length) body.tools = tools.map((t) => ({ type: 'function', function: t }));
  const data = await call(endpoint(cfg), { method: 'POST', headers: headers(cfg), body: JSON.stringify(body) }, signal, cfg.apiKey);
  noteUsage(purpose, cfg, data.usage);
  const message = data.choices && data.choices[0] && data.choices[0].message;
  if (!message) throw new Error(`模型接口响应缺少 choices：${redact(JSON.stringify(data), cfg.apiKey).slice(0, 200)}`);
  return {
    text: message.content || '',
    calls: (message.tool_calls || []).map((c) => ({ id: c.id, name: c.function.name, ...parseArgs(c.function.arguments) })),
    assistant: message,
  };
}

/**
 * OpenAI Responses API（/v1/responses）。历史还是按 Chat Completions 的样子存（换格式不用改历史），
 * 发出去时翻成 Responses 的 input，回来再翻回一条 assistant 消息。不在服务商那边存对话（store:false）。
 */
function toResponsesInput(messages) {
  const input = [];
  const parts = (content, role) => {
    if (!Array.isArray(content)) return String(content ?? '');
    return content.map((p) => {
      if (p.type === 'image_url') return { type: 'input_image', image_url: (p.image_url && p.image_url.url) || p.image_url };
      return { type: role === 'assistant' ? 'output_text' : 'input_text', text: String(p.text ?? '') };
    });
  };
  for (const m of messages) {
    if (m.role === 'tool') {
      input.push({ type: 'function_call_output', call_id: m.tool_call_id, output: typeof m.content === 'string' ? m.content : JSON.stringify(m.content) });
    } else if (m.role === 'assistant') {
      const text = Array.isArray(m.content) ? m.content.map((p) => p.text || '').join('') : String(m.content || '');
      if (text) input.push({ role: 'assistant', content: text });
      for (const c of m.tool_calls || []) input.push({ type: 'function_call', call_id: c.id, name: c.function.name, arguments: c.function.arguments || '{}' });
    } else {
      input.push({ role: m.role === 'system' ? 'developer' : 'user', content: parts(m.content, m.role) });
    }
  }
  return input;
}
async function completeResponses({ cfg, system, messages, tools, signal, purpose }) {
  const body = { model: cfg.model, instructions: system, input: toResponsesInput(messages), store: false };
  if (tools.length) body.tools = tools.map((t) => ({ type: 'function', name: t.name, description: t.description, parameters: t.parameters }));
  const data = await call(endpoint(cfg), { method: 'POST', headers: headers(cfg), body: JSON.stringify(body) }, signal, cfg.apiKey);
  noteUsage(purpose, cfg, data.usage);
  if (data.error) throw new Error(`模型接口出错：${redact(JSON.stringify(data.error), cfg.apiKey).slice(0, 300)}`);
  const output = Array.isArray(data.output) ? data.output : null;
  if (!output) throw new Error(`模型接口响应缺少 output：${redact(JSON.stringify(data), cfg.apiKey).slice(0, 200)}`);
  let text = '';
  const calls = [];
  for (const item of output) {
    if (item.type === 'message') {
      for (const p of item.content || []) {
        if (p.type === 'output_text') text += p.text || '';
        else if (p.type === 'refusal') throw new Error('模型拒绝了这次请求');
      }
    } else if (item.type === 'function_call') {
      calls.push({ id: item.call_id || item.id, name: item.name, ...parseArgs(item.arguments) });
    }
  }
  const assistant = { role: 'assistant', content: text };
  if (calls.length) assistant.tool_calls = calls.map((c) => ({ id: c.id, type: 'function', function: { name: c.name, arguments: JSON.stringify(c.args) } }));
  return { text, calls, assistant };
}

function toolResults(cfg, results) {
  if (cfg.format === 'anthropic') {
    return [{
      role: 'user',
      content: results.map((r) => ({ type: 'tool_result', tool_use_id: r.id, content: r.content, is_error: !!r.isError })),
    }];
  }
  return results.map((r) => ({ role: 'tool', tool_call_id: r.id, content: r.content }));
}

function imageMessage(cfg, mime, base64, text) {
  if (cfg.format === 'anthropic') {
    return { role: 'user', content: [{ type: 'image', source: { type: 'base64', media_type: mime, data: base64 } }, { type: 'text', text }] };
  }
  return { role: 'user', content: [{ type: 'image_url', image_url: { url: `data:${mime};base64,${base64}` } }, { type: 'text', text }] };
}

async function listModels(cfg) {
  const data = await call(endpoint(cfg, 'models'), { headers: headers(cfg) }, undefined, cfg.apiKey);
  return (data.data || data.models || []).map((m) => m.id || m.name).filter(Boolean).sort();
}

module.exports = { complete, toolResults, imageMessage, listModels, onUsage, withState, setWorld, toResponsesInput };
