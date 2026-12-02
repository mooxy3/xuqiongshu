'use strict';

const fs = require('node:fs');
const path = require('node:path');

const MANIFEST = 'asset-build.json';

function createAssetUrls({ id, paths }) {
  if (!/^[\w.-]+-[a-f0-9]{20}$/.test(id) || !Array.isArray(paths)) throw new Error('静态资源清单无效，请重新构建');
  const prefix = `/assets/${id}`;
  const available = new Set(paths);
  const version = (url) => available.has(url.split(/[?#]/, 1)[0]) ? `${prefix}${url}` : url;
  return {
    prefix,
    resolve(pathname) {
      if (!pathname.startsWith('/assets/')) return pathname;
      if (!pathname.startsWith(`${prefix}/`)) return null;
      const file = pathname.slice(prefix.length);
      return available.has(file) ? file : null;
    },
    rewrite(text) {
      // 只改清单中存在的站内文件。API、站外链接和相对引用保持原样。
      return text.replace(/(["'`])(\/[^\s"'`]+)\1/g, (_, quote, url) => `${quote}${version(url)}${quote}`)
        .replace(/(url\(\s*)(\/[^\s"'`()]+)(\s*\))/g, (_, open, url, close) => `${open}${version(url)}${close}`);
    },
  };
}

function readAssetUrls(publicDir) {
  return createAssetUrls(JSON.parse(fs.readFileSync(path.join(publicDir, MANIFEST), 'utf8')));
}

module.exports = { createAssetUrls, readAssetUrls, MANIFEST };
