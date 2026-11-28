// 上网：搜索、读网页、取图片。不能访问本机和内网。要在网页上滚动、点按钮、打字，见 browser.js。
'use strict';

const dns = require('dns').promises;
const net = require('net');

const TIMEOUT_MS = 15000;
const MAX_BYTES = 2 * 1024 * 1024;
const MAX_HOPS = 5;
const MAX_TEXT = 8000;
const MAX_RESULTS = 8;
const MAX_LINKS = 15;
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const MAX_PAGE_IMAGES = 10;
const MAX_IMAGE_RESULTS = 8;
const SMALL_IMAGE = 64; // 标明了尺寸且不超过这么大的，多半是图标
const NOT_CONTENT = /\.svg(\?|$)|sprite|spacer|blank|pixel|favicon|logo|avatar|icon/i;
const HEADERS = { 'user-agent': 'GrowingMemory/1.0', accept: 'text/html,text/plain,application/json;q=0.9,*/*;q=0.5', 'accept-language': 'zh-CN,zh;q=0.9,en;q=0.8' };
const TEXT_TYPES = /text\/|json|xml/;

function isPrivateAddress(address) {
  const ip = address.toLowerCase().replace(/^::ffff:/, '');
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31)
      || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
  }
  return ip === '::' || ip === '::1' || /^f[cd]/.test(ip) || /^fe[89ab]/.test(ip) || /^ff/.test(ip);
}

/** 每一跳都检查，防止跳转到本机服务（那里存着 API Key）或内网设备。 */
async function assertPublic(href, lookup) {
  const url = new URL(href);
  if (!['http:', 'https:'].includes(url.protocol)) throw new Error('只能打开 http 或 https 网址');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const addresses = net.isIP(host) ? [host] : (await lookup(host, { all: true })).map((a) => a.address);
  if (!addresses.length || addresses.some(isPrivateAddress)) throw new Error('不能访问本机或内网地址');
}

async function get(href, { signal, fetchImpl = fetch, lookup = dns.lookup } = {}) {
  const timeout = AbortSignal.timeout(TIMEOUT_MS);
  const merged = signal ? AbortSignal.any([signal, timeout]) : timeout;
  let current = href;
  for (let hop = 0; hop <= MAX_HOPS; hop++) {
    await assertPublic(current, lookup);
    const res = await fetchImpl(current, { redirect: 'manual', signal: merged, headers: HEADERS });
    const location = res.headers.get('location');
    if (res.status >= 300 && res.status < 400 && location) {
      current = new URL(location, current).href;
      continue;
    }
    if (!res.ok) throw new Error(`网站返回 ${res.status}`);
    return { res, url: current };
  }
  throw new Error('跳转次数太多');
}

async function readBody(res, limit = MAX_BYTES) {
  const chunks = [];
  let size = 0;
  for await (const chunk of res.body) {
    chunks.push(chunk);
    size += chunk.length;
    if (size >= limit) break;
  }
  return Buffer.concat(chunks);
}

function decode(buffer, contentType) {
  const head = buffer.subarray(0, 2048).toString('latin1');
  const name = (/charset=["']?([\w-]+)/i.exec(contentType || '') || /charset=["']?([\w-]+)/i.exec(head) || [])[1] || 'utf-8';
  try {
    return new TextDecoder(name).decode(buffer);
  } catch {
    return new TextDecoder().decode(buffer);
  }
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ensp: ' ', emsp: ' ', mdash: '—', ndash: '–', hellip: '…', ldquo: '“', rdquo: '”', lsquo: '‘', rsquo: '’', middot: '·' };
function decodeEntities(text) {
  return text.replace(/&(#x[\da-f]+|#\d+|\w+);/gi, (whole, code) => {
    if (code[0] !== '#') return ENTITIES[code.toLowerCase()] ?? whole;
    const n = code[1].toLowerCase() === 'x' ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
    return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : whole;
  });
}

const stripTags = (html) => decodeEntities(html.replace(/<[^>]*>/g, '')).replace(/\s+/g, ' ').trim();

function htmlToText(html) {
  const body = html
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript|svg|template|head|nav|footer|iframe|form)\b[\s\S]*?<\/\1\s*>/gi, ' ')
    .replace(/<\/?(p|div|br|li|tr|h[1-6]|section|article|blockquote|pre|ul|ol|table)\b[^>]*>/gi, '\n')
    .replace(/<[^>]*>/g, ' ');
  return decodeEntities(body).replace(/[ \t\f\r ]+/g, ' ').replace(/ ?\n ?/g, '\n').replace(/\n{2,}/g, '\n').trim();
}

function extractLinks(html, base) {
  const links = new Map();
  for (const m of html.matchAll(/<a\b[^>]*href=["']([^"'#]+)[^>]*>([\s\S]*?)<\/a>/gi)) {
    if (links.size >= MAX_LINKS) break;
    const title = stripTags(m[2]);
    if (!title) continue;
    try {
      const url = new URL(decodeEntities(m[1]), base);
      if (['http:', 'https:'].includes(url.protocol) && !links.has(url.href)) links.set(url.href, title.slice(0, 60));
    } catch { /* 坏链接跳过 */ }
  }
  return [...links].map(([url, title]) => ({ url, title }));
}

const attr = (tag, name) => (new RegExp(`\\b${name}=["']([^"']+)["']`, 'i').exec(tag) || [])[1];

/** 找出网页里值得看的图片：先是网页的封面图，再是正文里的图，跳过图标和占位图。 */
function extractImages(html, base) {
  const images = new Map();
  const add = (src, alt) => {
    if (!src || images.size >= MAX_PAGE_IMAGES) return;
    try {
      const url = new URL(decodeEntities(src), base);
      if (!['http:', 'https:'].includes(url.protocol) || NOT_CONTENT.test(url.href) || images.has(url.href)) return;
      images.set(url.href, stripTags(alt || '').slice(0, 60));
    } catch { /* 坏地址跳过 */ }
  };
  for (const [tag] of html.matchAll(/<meta\b[^>]*>/gi)) {
    if (/(property|name)=["'](og:image|twitter:image)(:src)?["']/i.test(tag)) add(attr(tag, 'content'), '封面图');
  }
  for (const [tag] of html.matchAll(/<img\b[^>]*>/gi)) {
    const width = Number(attr(tag, 'width'));
    const height = Number(attr(tag, 'height'));
    if ((width && width <= SMALL_IMAGE) || (height && height <= SMALL_IMAGE)) continue;
    add(attr(tag, 'data-src') || attr(tag, 'data-original') || attr(tag, 'src'), attr(tag, 'alt'));
  }
  return [...images].map(([url, alt]) => ({ url, alt }));
}

/** 打开一个网页，取出正文、链接和图片。 */
async function readPage(href, options) {
  const { res, url } = await get(href, options);
  const type = res.headers.get('content-type') || '';
  if (type && !TEXT_TYPES.test(type)) throw new Error(`不是文本网页（${type.split(';')[0]}）`);
  const raw = decode(await readBody(res), type);
  const isHtml = /html/.test(type) || /^\s*</.test(raw);
  const text = isHtml ? htmlToText(raw) : raw.trim();
  const title = isHtml ? stripTags((/<title[^>]*>([\s\S]*?)<\/title>/i.exec(raw) || [])[1] || '') : '';
  return { url, title, text: text.slice(0, MAX_TEXT), truncated: text.length > MAX_TEXT, links: isHtml ? extractLinks(raw, url) : [], images: isHtml ? extractImages(raw, url) : [] };
}

const IMAGE_TYPES = { 'image/jpeg': 'jpg', 'image/jpg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif' };

/** 下载一张网上的图片，同样不能访问本机和内网。 */
async function fetchImage(href, options) {
  const { res, url } = await get(href, options);
  const type = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  const ext = IMAGE_TYPES[type];
  if (!ext) throw new Error(`不是支持的图片（${type || '未知类型'}）`);
  const buffer = await readBody(res, MAX_IMAGE_BYTES);
  if (buffer.length >= MAX_IMAGE_BYTES) throw new Error('图片太大（超过 8MB）');
  return { url, ext, buffer };
}

/** 必应结果页的链接可能是跳转地址，真实网址在 u 参数里。 */
function unwrapBing(href) {
  try {
    const url = new URL(href);
    const u = url.searchParams.get('u');
    if (url.hostname.endsWith('bing.com') && u && u.startsWith('a1')) return Buffer.from(u.slice(2), 'base64url').toString();
  } catch { /* 原样返回 */ }
  return href;
}

function parseBing(html) {
  const out = [];
  for (const part of html.split(/<li[^>]*class="[^"]*\bb_algo\b[^"]*"/).slice(1)) {
    const link = /<h2[^>]*>\s*<a[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/.exec(part);
    if (!link) continue;
    const snippet = /<p\b[^>]*>([\s\S]*?)<\/p>/.exec(part);
    out.push({ url: unwrapBing(decodeEntities(link[1])), title: stripTags(link[2]), snippet: snippet ? stripTags(snippet[1]) : '' });
  }
  return out;
}

function parseDuckDuckGo(html) {
  const out = [];
  for (const part of html.split(/class="[^"]*\bresult__body\b/).slice(1)) {
    const link = /<a[^>]*class="[^"]*result__a[^"]*"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/.exec(part);
    if (!link) continue;
    const href = new URL(decodeEntities(link[1]), 'https://duckduckgo.com');
    const snippet = /class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/a>/.exec(part);
    out.push({ url: href.searchParams.get('uddg') || href.href, title: stripTags(link[2]), snippet: snippet ? stripTags(snippet[1]) : '' });
  }
  return out;
}

const ENGINES = [
  { name: '必应', url: (q) => `https://cn.bing.com/search?q=${encodeURIComponent(q)}`, parse: parseBing },
  { name: 'DuckDuckGo', url: (q) => `https://html.duckduckgo.com/html/?q=${encodeURIComponent(q)}`, parse: parseDuckDuckGo },
];

/** 依次试搜索引擎，第一个有结果的就用。 */
async function search(query, options = {}) {
  const errors = [];
  for (const engine of ENGINES) {
    try {
      const { res } = await get(engine.url(query), options);
      const results = engine.parse(decode(await readBody(res), res.headers.get('content-type')))
        .filter((r) => /^https?:/.test(r.url))
        .slice(0, MAX_RESULTS);
      if (results.length) return { engine: engine.name, results };
      errors.push(`${engine.name}没有结果`);
    } catch (err) {
      if (options.signal && options.signal.aborted) throw err;
      errors.push(`${engine.name}：${err.message}`);
    }
  }
  throw new Error(`搜索失败（${errors.join('；')}）`);
}

function parseBingImages(html) {
  const out = [];
  for (const m of html.matchAll(/\bm="(\{[^"]*\})"/g)) {
    try {
      const data = JSON.parse(decodeEntities(m[1]));
      if (/^https?:/.test(data.murl || '') && !NOT_CONTENT.test(data.murl)) out.push({ url: data.murl, title: stripTags(data.t || '').slice(0, 60), page: data.purl || '' });
    } catch { /* 这一条解析不了就跳过 */ }
  }
  return out;
}

/** 维基共享资源的公开接口。图片多为百科类，日常内容不一定全。 */
function parseCommons(raw) {
  const pages = Object.values(JSON.parse(raw).query?.pages || {});
  return pages
    .sort((a, b) => (a.index || 0) - (b.index || 0))
    .map((p) => ({ info: (p.imageinfo || [])[0], title: p.title }))
    .filter(({ info }) => info && IMAGE_TYPES[info.mime])
    .map(({ info, title }) => ({ url: info.thumburl || info.url, title: String(title).replace(/^File:/, '').replace(/\.\w+$/, '').slice(0, 60), page: info.descriptionurl || '' }));
}

const IMAGE_ENGINES = [
  { name: '必应图片', url: (q) => `https://cn.bing.com/images/search?q=${encodeURIComponent(q)}`, parse: parseBingImages },
  { name: '维基共享资源', url: (q) => `https://commons.wikimedia.org/w/api.php?action=query&format=json&generator=search&gsrnamespace=6&gsrlimit=${MAX_IMAGE_RESULTS}&gsrsearch=${encodeURIComponent(q)}&prop=imageinfo&iiprop=url|mime&iiurlwidth=960`, parse: parseCommons },
];

/** 搜图片，返回图片网址，要真正看图还得再打开。第一个有结果的引擎就用。 */
async function searchImages(query, options = {}) {
  const errors = [];
  for (const engine of IMAGE_ENGINES) {
    try {
      const { res } = await get(engine.url(query), options);
      const results = engine.parse(decode(await readBody(res), res.headers.get('content-type'))).slice(0, MAX_IMAGE_RESULTS);
      if (results.length) return { engine: engine.name, results };
      errors.push(`${engine.name}没有结果`);
    } catch (err) {
      if (options.signal && options.signal.aborted) throw err;
      errors.push(`${engine.name}：${err.message}`);
    }
  }
  throw new Error(`没搜到图片（${errors.join('；')}）`);
}

module.exports = { search, searchImages, readPage, fetchImage, extractImages, parseBingImages, parseCommons, htmlToText, isPrivateAddress, parseBing, parseDuckDuckGo };
