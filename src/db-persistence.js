'use strict';

const crypto = require('node:crypto');

const MAX_PART_BYTES = 128 * 1024;
const jsonBytes = (value) => Buffer.byteLength(JSON.stringify(value));
const hash = (value) => crypto.createHash('sha256').update(typeof value === 'string' ? value : JSON.stringify(value)).digest('hex');
const bucketOf = (key, count) => parseInt(hash(String(key)).slice(0, 8), 16) & (count - 1);

// 很长的对象数组（比如几万条隧道）按“表”存：字段名只写一次，每行是 [哪些字段在的位掩码, ...这些字段的值]。
// 只是换个写法，读回来和原来一模一样（不取整、不丢字段；值为 null 的字段照样保留）。
const MAX_TABLE_KEYS = 30;
const plainObject = (v) => v && typeof v === 'object' && !Array.isArray(v);
function tableKeys(arr) {
  const keys = [];
  const seen = new Set();
  for (const entry of arr) {
    if (!plainObject(entry)) return null;
    for (const k in entry) {
      if (entry[k] === undefined || seen.has(k)) continue;
      seen.add(k);
      keys.push(k);
      if (keys.length > MAX_TABLE_KEYS) return null;
    }
  }
  return keys.length ? keys : null;
}
function toRow(entry, keys) {
  let mask = 0;
  const row = [0];
  keys.forEach((k, i) => { if (entry[k] !== undefined) { mask |= 1 << i; row.push(entry[k]); } });
  row[0] = mask;
  return row;
}
function fromRow(row, keys) {
  const out = {};
  let j = 1;
  keys.forEach((k, i) => { if (row[0] & (1 << i)) out[k] = row[j++]; });
  return out;
}
/** 把数组切成不超过 MAX_PART_BYTES 的几块：每条只序列化一次，累加字节数（原来每加一条就把整块重新序列化，越大越慢）。 */
function chunkArray(key, arr) {
  const keys = tableKeys(arr);
  const rows = keys ? arr.map((entry) => toRow(entry, keys)) : arr;
  const shell = (index, value) => (keys ? { key, kind: 'rows', index, keys, value } : { key, kind: 'array', index, value });
  const parts = [];
  let chunk = [];
  let bytes = 0;
  let base = jsonBytes(shell(0, []));
  for (const entry of rows) {
    const size = jsonBytes(entry) + (chunk.length ? 1 : 0);
    if (chunk.length && base + bytes + size > MAX_PART_BYTES) {
      parts.push(shell(parts.length, chunk));
      chunk = [];
      bytes = 0;
      base = jsonBytes(shell(parts.length, []));
      bytes += size - 1;
    } else bytes += size;
    chunk.push(entry);
  }
  parts.push(shell(parts.length, chunk));
  return parts;
}

function encodeParts(value) {
  const source = value && typeof value.toJSON === 'function' ? value.toJSON() : value;
  if (!source || typeof source !== 'object' || Array.isArray(source)) return [{ key: '$', kind: 'value', value: source }];
  const parts = [];
  const core = {};
  for (const key of Object.keys(source).sort()) {
    const item = source[key];
    if (Array.isArray(item) && jsonBytes(item) > MAX_PART_BYTES / 2) {
      parts.push(...chunkArray(key, item));
    } else if (item && typeof item === 'object' && !Array.isArray(item) && jsonBytes(item) > MAX_PART_BYTES / 2) {
      const entries = Object.entries(item);
      let buckets = 2;
      let grouped;
      do {
        grouped = Array.from({ length: buckets }, () => ({}));
        for (const [entryKey, entryValue] of entries) grouped[bucketOf(entryKey, buckets)][entryKey] = entryValue;
        if (grouped.every((bucket, index) => jsonBytes({ key, kind: 'object', index, buckets, value: bucket }) <= MAX_PART_BYTES)) break;
        buckets *= 2;
      } while (buckets <= 1024);
      for (let index = 0; index < grouped.length; index++) {
        if (Object.keys(grouped[index]).length) parts.push({ key, kind: 'object', index, buckets, value: grouped[index] });
      }
    } else {
      core[key] = item;
      if (jsonBytes({ key: '$', kind: 'core', value: core }) > MAX_PART_BYTES) {
        delete core[key];
        parts.push({ key, kind: 'value', value: item });
      }
    }
  }
  if (Object.keys(core).length) parts.unshift({ key: '$', kind: 'core', value: core });
  return parts;
}

function decodeParts(parts) {
  let result = {};
  for (const part of parts) {
    if (part.kind === 'value' && part.key === '$') return part.value;
    if (part.kind === 'core') result = { ...result, ...part.value };
    else if (part.kind === 'value') result[part.key] = part.value;
    else if (part.kind === 'array') {
      if (!Array.isArray(result[part.key])) result[part.key] = [];
      for (const entry of part.value) result[part.key].push(entry);
    } else if (part.kind === 'rows') {
      if (!Array.isArray(result[part.key])) result[part.key] = [];
      for (const row of part.value) result[part.key].push(fromRow(row, part.keys));
    } else if (part.kind === 'object') result[part.key] = { ...(result[part.key] || {}), ...part.value };
    else throw new Error(`未知 part 类型：${part.kind}`);
  }
  return result;
}

class PartStore {
  constructor(client, collection, prefix = 'mem') {
    this.client = client;
    this.collection = collection;
    this.prefix = prefix;
    this.saving = null;
    this.pending = null;
    this.generation = 0;
  }

  async load() {
    const head = await this.client.get(this.collection, `${this.prefix}.head`);
    const prev = await this.client.get(this.collection, `${this.prefix}.prev`);
    if (!head && !prev) return { found: false, value: null };
    const documents = await this.client.list(this.collection, { prefix: 'p.' });
    const byId = new Map(documents.map((row) => [row.id, row.data]));
    for (const pointer of [head, prev]) {
      if (!pointer || pointer.data?.schema !== 1 || !Array.isArray(pointer.data.parts)) continue;
      try {
        const parts = pointer.data.parts.map((meta) => {
          const data = byId.get(meta.id);
          if (!data || hash(data) !== meta.id.slice(2)) throw new Error(`part ${meta.id} 缺失或损坏`);
          return data;
        });
        this.generation = Number(pointer.data.gen) || 0;
        return { found: true, value: decodeParts(parts), used: pointer === head ? 'head' : 'prev' };
      } catch (error) { console.warn(`[持久化] ${this.prefix} 提交不可用，尝试上一代：${error.message}`); }
    }
    throw new Error(`${this.prefix}.head 和 ${this.prefix}.prev 都不完整，拒绝静默重置`);
  }

  save(value) {
    this.pending = value && typeof value.toJSON === 'function' ? value.toJSON() : structuredClone(value);
    if (!this.saving) this.saving = this._drain().finally(() => { this.saving = null; });
    return this.saving;
  }

  async _drain() {
    let result;
    while (this.pending !== null) {
      const value = this.pending;
      this.pending = null;
      result = await this._commit(value);
    }
    return result;
  }

  async _commit(value) {
    const rawParts = encodeParts(value);
    const parts = rawParts.map((data) => ({ id: `p.${hash(data)}`, data }));
    const existing = new Set((await this.client.list(this.collection, { prefix: 'p.', summary: true })).map((row) => row.id));
    let written = 0;
    const failAfter = Number(process.env.GM_TEST_FAIL_AFTER_PARTS);
    for (const part of parts) {
      if (!existing.has(part.id)) {
        await this.client.put(this.collection, part.id, part.data);
        written++;
        if (Number.isFinite(failAfter) && failAfter >= 0 && written >= failAfter) throw new Error('GM_TEST_FAIL_AFTER_PARTS injected failure');
      }
    }
    const current = await this.client.get(this.collection, `${this.prefix}.head`);
    if (current) await this.client.put(this.collection, `${this.prefix}.prev`, current.data);
    const pointer = { schema: 1, gen: Math.max(this.generation, Number(current?.data?.gen) || 0) + 1, parts: parts.map((part) => ({ id: part.id, key: part.data.key, kind: part.data.kind })), savedAt: new Date().toISOString() };
    await this.client.put(this.collection, `${this.prefix}.head`, pointer);
    this.generation = pointer.gen;
    setImmediate(() => this.gc().catch((error) => console.warn(`[持久化] part GC 失败：${error.message}`)));
    return { written, total: parts.length, gen: pointer.gen };
  }

  async gc() {
    const [head, prev, docs] = await Promise.all([
      this.client.get(this.collection, `${this.prefix}.head`),
      this.client.get(this.collection, `${this.prefix}.prev`),
      this.client.list(this.collection, { prefix: 'p.', summary: true }),
    ]);
    const keep = new Set([...(head?.data?.parts || []), ...(prev?.data?.parts || [])].map((part) => part.id));
    await Promise.all(docs.filter((doc) => !keep.has(doc.id)).map((doc) => this.client.del(this.collection, doc.id)));
  }
}

class BatchLog {
  constructor(client, collection) {
    this.client = client;
    this.collection = collection;
    this.buffers = { s: [], u: [] };
    this.bytes = { s: 0, u: 0 };
    this.seq = 0;
    this.timer = null;
  }
  append(kind, value) {
    const type = kind === 'usage' ? 'u' : 's';
    this.buffers[type].push(value);
    this.bytes[type] += jsonBytes(value);
    if (this.buffers[type].length >= 200 || this.bytes[type] >= 100 * 1024) return this.flush();
    if (!this.timer) { this.timer = setTimeout(() => { this.timer = null; this.flush().catch((e) => console.warn(`[日志] flush 失败：${e.message}`)); }, 1000); this.timer.unref(); }
    return Promise.resolve();
  }
  async flush() {
    clearTimeout(this.timer); this.timer = null;
    for (const type of ['s', 'u']) {
      const rows = this.buffers[type];
      if (!rows.length) continue;
      this.buffers[type] = []; this.bytes[type] = 0;
      const id = `${type}.${String(Date.now()).padStart(13, '0')}.${String(this.seq++).padStart(4, '0')}`;
      await this.client.put(this.collection, id, { rows });
    }
  }
  async load(kind) {
    const prefix = kind === 'usage' ? 'u.' : 's.';
    return (await this.client.list(this.collection, { prefix })).flatMap((doc) => Array.isArray(doc.data?.rows) ? doc.data.rows : []);
  }
}

module.exports = { BatchLog, MAX_PART_BYTES, PartStore, decodeParts, encodeParts, hash };
