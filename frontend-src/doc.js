// 「工作」交来的文档：在聊天里显示成一张文档卡片。Markdown 自己解析成 DOM（不用 innerHTML，不执行任何东西）
const el = (tag, text, cls) => {
  const e = document.createElement(tag);
  if (text != null) e.textContent = text;
  if (cls) e.className = cls;
  return e;
};

/** 行内：`代码`、**粗体**、*斜体*、[文字](http 链接) */
function inline(text) {
  const frag = document.createDocumentFragment();
  const re = /(`[^`\n]+`)|(\*\*[^*\n]+\*\*)|(\*[^*\s][^*\n]*\*)|(\[[^\]\n]+\]\((https?:\/\/[^)\s]+)\))/g;
  let last = 0;
  let m;
  while ((m = re.exec(text))) {
    if (m.index > last) frag.append(text.slice(last, m.index));
    if (m[1]) frag.append(el('code', m[1].slice(1, -1)));
    else if (m[2]) frag.append(el('strong', m[2].slice(2, -2)));
    else if (m[3]) frag.append(el('em', m[3].slice(1, -1)));
    else {
      const a = el('a', m[4].slice(1, m[4].indexOf('](')));
      a.href = m[5];
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      frag.append(a);
    }
    last = re.lastIndex;
  }
  if (last < text.length) frag.append(text.slice(last));
  return frag;
}

const cells = (line) => line.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());

/** 块：标题、分隔线、引用、表格、有序/无序列表、代码块、段落 */
export function renderMarkdown(text) {
  const out = document.createDocumentFragment();
  const lines = String(text || '').replace(/\r\n/g, '\n').split('\n');
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (/^\s*```/.test(line)) {
      const lang = line.trim().slice(3).trim();
      const body = [];
      i++;
      while (i < lines.length && !/^\s*```/.test(lines[i])) body.push(lines[i++]);
      i++;
      const pre = el('pre');
      const code = el('code', body.join('\n'));
      if (lang) pre.dataset.lang = lang;
      pre.append(code);
      out.append(pre);
      continue;
    }
    if (!line.trim()) { i++; continue; }
    const h = line.match(/^\s*(#{1,6})\s+(.*)$/);
    if (h) { const e = el(`h${Math.min(6, h[1].length + 1)}`); e.append(inline(h[2])); out.append(e); i++; continue; }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) { out.append(el('hr')); i++; continue; }
    if (/^\s*>/.test(line)) {
      const q = el('blockquote');
      const body = [];
      while (i < lines.length && /^\s*>/.test(lines[i])) body.push(lines[i++].replace(/^\s*>\s?/, ''));
      q.append(renderMarkdown(body.join('\n')));
      out.append(q);
      continue;
    }
    if (/\|/.test(line) && i + 1 < lines.length && /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(lines[i + 1])) {
      const wrap = el('div', undefined, 'doc-table');
      const table = el('table');
      const head = el('tr');
      for (const c of cells(line)) { const th = el('th'); th.append(inline(c)); head.append(th); }
      const thead = el('thead'); thead.append(head); table.append(thead);
      const tbody = el('tbody');
      i += 2;
      while (i < lines.length && /\|/.test(lines[i]) && lines[i].trim()) {
        const tr = el('tr');
        for (const c of cells(lines[i])) { const td = el('td'); td.append(inline(c)); tr.append(td); }
        tbody.append(tr);
        i++;
      }
      table.append(tbody);
      wrap.append(table);
      out.append(wrap);
      continue;
    }
    const li = line.match(/^(\s*)([-*+•]|\d+[.)])\s+(.*)$/);
    if (li) {
      const ordered = /\d/.test(li[2]);
      const list = el(ordered ? 'ol' : 'ul');
      while (i < lines.length) {
        const m = lines[i].match(/^(\s*)([-*+•]|\d+[.)])\s+(.*)$/);
        if (!m || /\d/.test(m[2]) !== ordered) break;
        const item = el('li');
        if (m[1].length >= 2) item.className = 'sub';
        item.append(inline(m[3]));
        list.append(item);
        i++;
      }
      out.append(list);
      continue;
    }
    const para = [];
    while (i < lines.length && lines[i].trim() && !/^\s*(#{1,6}\s|```|>|([-*+•]|\d+[.)])\s)/.test(lines[i])) para.push(lines[i++]);
    if (!para.length) para.push(lines[i++]);
    const p = el('p');
    para.forEach((t, k) => { if (k) p.append(el('br')); p.append(inline(t)); });
    out.append(p);
  }
  return out;
}

/** 第一行“# 标题”当文档名；没有就取第一行 */
export function docTitle(text) {
  const first = String(text || '').split('\n').find((l) => l.trim()) || '';
  return first.replace(/^\s*#{1,6}\s*/, '').replace(/[*`]/g, '').trim().slice(0, 60) || '文档';
}

/** 文档卡片：标题栏（复制、下载 .md）、正文，太长先收起 */
export function docCard(text, { onCopied } = {}) {
  const title = docTitle(text);
  const card = el('div', undefined, 'doc-card');
  const bar = el('div', undefined, 'doc-bar');
  const name = el('span', undefined, 'doc-name');
  name.append(el('i', 'DOC //'), el('b', title));
  const chars = el('span', `${String(text).length} 字`, 'doc-size');
  const copy = el('button', '复制', 'qbtn');
  copy.type = 'button';
  copy.onclick = async () => {
    try { await navigator.clipboard.writeText(text); copy.textContent = '已复制'; } catch { copy.textContent = '复制不了'; }
    setTimeout(() => { copy.textContent = '复制'; }, 1500);
    if (onCopied) onCopied();
  };
  const save = el('button', '下载 .md', 'qbtn');
  save.type = 'button';
  save.onclick = () => {
    const url = URL.createObjectURL(new Blob([text], { type: 'text/markdown;charset=utf-8' }));
    const a = el('a');
    a.href = url;
    a.download = `${title.replace(/[\\/:*?"<>|]+/g, '_')}.md`;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  bar.append(name, chars, copy, save);
  const body = el('div', undefined, 'doc-body');
  body.append(renderMarkdown(text));
  card.append(bar, body);
  // 太长先收起，点“展开全文”看完
  requestAnimationFrame(() => {
    if (body.scrollHeight <= 520) return;
    card.classList.add('folded');
    const more = el('button', '展开全文', 'doc-more');
    more.type = 'button';
    more.onclick = () => {
      const folded = card.classList.toggle('folded');
      more.textContent = folded ? '展开全文' : '收起';
      if (folded) card.scrollIntoView({ block: 'nearest' });
    };
    card.append(more);
  });
  return card;
}
