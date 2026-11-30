// 交文件：自己写出 Word（docx）、Excel（xlsx）、PowerPoint（pptx），不靠第三方库。
// 这三种都是一个 zip，里面装着几份 XML。这里只写用得上的那一小部分，Office、WPS、LibreOffice 都能打开。
'use strict';

const zlib = require('zlib');

// ---------- zip ----------
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(buf) {
  if (typeof zlib.crc32 === 'function') return zlib.crc32(buf) >>> 0;
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** entries：[[路径, 字符串或 Buffer]] → zip 的 Buffer */
function zip(entries) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  const time = ((12 << 11) | (0 << 5)) & 0xffff; // 固定时间，生成的文件每次一样
  const date = (((2026 - 1980) << 9) | (1 << 5) | 1) & 0xffff;
  for (const [name, content] of entries) {
    const data = Buffer.isBuffer(content) ? content : Buffer.from(String(content), 'utf8');
    const packed = zlib.deflateRawSync(data, { level: 9 });
    const nameBuf = Buffer.from(name, 'utf8');
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6); // 名字是 UTF-8
    local.writeUInt16LE(8, 8);
    local.writeUInt16LE(time, 10);
    local.writeUInt16LE(date, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(8, 10);
    central.writeUInt16LE(time, 12);
    central.writeUInt16LE(date, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(packed.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, nameBuf, packed);
    centrals.push(central, nameBuf);
    offset += 30 + nameBuf.length + packed.length;
  }
  const dir = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(dir.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, dir, end]);
}

// ---------- 共用 ----------
const XML_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
/** XML 里放文字：转义，去掉 XML 不允许的控制字符 */
const esc = (s) => String(s ?? '')
  .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f￾￿]/g, '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PKG_REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const rels = (list) => `${XML_HEAD}<Relationships xmlns="${PKG_REL}">${list.map(([id, type, target, external]) => `<Relationship Id="${id}" Type="${REL}/${type}" Target="${esc(target)}"${external ? ' TargetMode="External"' : ''}/>`).join('')}</Relationships>`;
const types = (overrides, defaults = []) => `${XML_HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>${defaults.map(([ext, t]) => `<Default Extension="${ext}" ContentType="${t}"/>`).join('')}${overrides.map(([part, t]) => `<Override PartName="${part}" ContentType="${t}"/>`).join('')}</Types>`;
const core = (title) => `${XML_HEAD}<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:title>${esc(title)}</dc:title><dc:creator>虚穹枢</dc:creator><dcterms:created xsi:type="dcterms:W3CDTF">${new Date().toISOString().replace(/\.\d+Z$/, 'Z')}</dcterms:created></cp:coreProperties>`;
const CORE_TYPE = ['/docProps/core.xml', 'application/vnd.openxmlformats-package.core-properties+xml'];

// ---------- Markdown → 块 ----------
/** 把 Markdown 拆成块：heading / para / list / table / code / quote / hr */
function blocks(text) {
  const lines = String(text || '').replace(/\r\n?/g, '\n').split('\n');
  const out = [];
  let i = 0;
  const isTableSep = (l) => /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(l || '');
  const cells = (l) => l.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
  while (i < lines.length) {
    const line = lines[i];
    if (/^\s*```/.test(line)) {
      const body = [];
      i++;
      while (i < lines.length && !/^\s*```/.test(lines[i])) body.push(lines[i++]);
      i++;
      out.push({ type: 'code', lines: body });
      continue;
    }
    if (!line.trim()) { i++; continue; }
    const h = line.match(/^\s*(#{1,6})\s+(.*)$/);
    if (h) { out.push({ type: 'heading', level: h[1].length, text: h[2].replace(/\s+#+\s*$/, '') }); i++; continue; }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) { out.push({ type: 'hr' }); i++; continue; }
    if (/^\s*>/.test(line)) {
      const body = [];
      while (i < lines.length && /^\s*>/.test(lines[i])) body.push(lines[i++].replace(/^\s*>\s?/, ''));
      out.push({ type: 'quote', lines: body.filter((l) => l.trim()) });
      continue;
    }
    if (line.includes('|') && isTableSep(lines[i + 1])) {
      const rows = [cells(line)];
      i += 2;
      while (i < lines.length && lines[i].includes('|') && lines[i].trim()) rows.push(cells(lines[i++]));
      out.push({ type: 'table', rows });
      continue;
    }
    const li = line.match(/^(\s*)([-*+•]|\d+[.)])\s+(.*)$/);
    if (li) {
      const ordered = /\d/.test(li[2]);
      const items = [];
      while (i < lines.length) {
        const m = lines[i].match(/^(\s*)([-*+•]|\d+[.)])\s+(.*)$/);
        if (!m || (/\d/.test(m[2]) !== ordered && m[1].length < 2)) break;
        items.push({ level: Math.min(2, Math.floor(m[1].replace(/\t/g, '    ').length / 2)), text: m[3], ordered: /\d/.test(m[2]) });
        i++;
      }
      out.push({ type: 'list', ordered, items });
      continue;
    }
    const para = [];
    while (i < lines.length && lines[i].trim() && !/^\s*(#{1,6}\s|```|>|([-*+•]|\d+[.)])\s)/.test(lines[i]) && !(lines[i].includes('|') && isTableSep(lines[i + 1]))) para.push(lines[i++].trim());
    if (!para.length) para.push(lines[i++].trim());
    out.push({ type: 'para', text: para.join('\n') });
  }
  return out;
}

/** 行内：拆成一段段 {text, bold, italic, code, link} */
function spans(text) {
  const out = [];
  const re = /(`[^`\n]+`)|(\*\*[^*\n]+\*\*|__[^_\n]+__)|(\*[^*\s][^*\n]*\*)|(\[[^\]\n]+\]\((https?:\/\/[^)\s]+)\))/g;
  let last = 0;
  let m;
  const s = String(text || '');
  while ((m = re.exec(s))) {
    if (m.index > last) out.push({ text: s.slice(last, m.index) });
    if (m[1]) out.push({ text: m[1].slice(1, -1), code: true });
    else if (m[2]) out.push({ text: m[2].slice(2, -2), bold: true });
    else if (m[3]) out.push({ text: m[3].slice(1, -1), italic: true });
    else out.push({ text: m[4].slice(1, m[4].indexOf('](')), link: m[5] });
    last = re.lastIndex;
  }
  if (last < s.length) out.push({ text: s.slice(last) });
  return out;
}
const plain = (text) => spans(text).map((x) => x.text).join('');

// ---------- Word ----------
const W_NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
const FONT_LATIN = 'Calibri';
const FONT_EA = 'Microsoft YaHei';
const DOCX_STYLES = `${XML_HEAD}<w:styles ${W_NS}>
<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="${FONT_LATIN}" w:hAnsi="${FONT_LATIN}" w:eastAsia="${FONT_EA}" w:cs="${FONT_LATIN}"/><w:sz w:val="22"/><w:szCs w:val="22"/><w:lang w:val="en-US" w:eastAsia="zh-CN"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="120" w:line="300" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>
<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>
<w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:pPr><w:spacing w:before="0" w:after="240"/><w:pBdr><w:bottom w:val="single" w:sz="8" w:space="6" w:color="2F5597"/></w:pBdr></w:pPr><w:rPr><w:b/><w:color w:val="1F2937"/><w:sz w:val="40"/><w:szCs w:val="40"/></w:rPr></w:style>
${[1, 2, 3, 4].map((n) => `<w:style w:type="paragraph" w:styleId="Heading${n}"><w:name w:val="heading ${n}"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:pPr><w:keepNext/><w:spacing w:before="${[0, 320, 260, 200, 160][n]}" w:after="${[0, 140, 120, 100, 80][n]}"/><w:outlineLvl w:val="${n - 1}"/></w:pPr><w:rPr><w:b/><w:color w:val="${['', '2F5597', '2F5597', '1F2937', '374151'][n]}"/><w:sz w:val="${[0, 32, 28, 24, 22][n]}"/><w:szCs w:val="${[0, 32, 28, 24, 22][n]}"/></w:rPr></w:style>`).join('\n')}
<w:style w:type="paragraph" w:styleId="Quote"><w:name w:val="Quote"/><w:basedOn w:val="Normal"/><w:pPr><w:ind w:left="360"/><w:pBdr><w:left w:val="single" w:sz="18" w:space="8" w:color="C7D2E0"/></w:pBdr></w:pPr><w:rPr><w:color w:val="4B5563"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Code"><w:name w:val="Code"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:after="0" w:line="240" w:lineRule="auto"/><w:shd w:val="clear" w:color="auto" w:fill="F3F4F6"/></w:pPr><w:rPr><w:rFonts w:ascii="Consolas" w:hAnsi="Consolas" w:eastAsia="${FONT_EA}"/><w:sz w:val="19"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="ListParagraph"><w:name w:val="List Paragraph"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:after="60"/></w:pPr></w:style>
<w:style w:type="character" w:styleId="Hyperlink"><w:name w:val="Hyperlink"/><w:rPr><w:color w:val="2563EB"/><w:u w:val="single"/></w:rPr></w:style>
<w:style w:type="table" w:styleId="TableGrid"><w:name w:val="Table Grid"/><w:pPr><w:spacing w:after="0"/></w:pPr><w:tblPr><w:tblBorders>${['top', 'left', 'bottom', 'right', 'insideH', 'insideV'].map((b) => `<w:${b} w:val="single" w:sz="4" w:space="0" w:color="BFC5CE"/>`).join('')}</w:tblBorders><w:tblCellMar><w:top w:w="60" w:type="dxa"/><w:left w:w="100" w:type="dxa"/><w:bottom w:w="60" w:type="dxa"/><w:right w:w="100" w:type="dxa"/></w:tblCellMar></w:tblPr></w:style>
</w:styles>`;
const lvls = (ordered) => [0, 1, 2].map((l) => `<w:lvl w:ilvl="${l}"><w:start w:val="1"/><w:numFmt w:val="${ordered ? ['decimal', 'lowerLetter', 'lowerRoman'][l] : 'bullet'}"/><w:lvlText w:val="${ordered ? `%${l + 1}.` : ['•', '◦', '▪'][l]}"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="${420 * (l + 1)}" w:hanging="300"/></w:pPr></w:lvl>`).join('');

function docx(markdown, { title } = {}) {
  const links = [];
  const ordered = []; // 每个有序列表一个编号实例，各自从 1 开始
  const run = (s, extra = '') => {
    const rpr = `${s.bold ? '<w:b/>' : ''}${s.italic ? '<w:i/>' : ''}${s.code ? `<w:rFonts w:ascii="Consolas" w:hAnsi="Consolas"/><w:shd w:val="clear" w:color="auto" w:fill="F3F4F6"/>` : ''}${extra}`;
    return String(s.text).split('\n').map((t, k) => `<w:r>${rpr ? `<w:rPr>${rpr}</w:rPr>` : ''}${k ? '<w:br/>' : ''}<w:t xml:space="preserve">${esc(t)}</w:t></w:r>`).join('');
  };
  const inline = (text, extra) => spans(text).map((s) => {
    if (!s.link) return run(s, extra);
    links.push(s.link);
    return `<w:hyperlink r:id="rIdL${links.length}">${run(s, `<w:rStyle w:val="Hyperlink"/>${extra || ''}`)}</w:hyperlink>`;
  }).join('');
  const p = (body, ppr = '') => `<w:p>${ppr ? `<w:pPr>${ppr}</w:pPr>` : ''}${body}</w:p>`;
  const body = [];
  const all = blocks(markdown);
  let first = true;
  for (const b of all) {
    if (b.type === 'heading') {
      const style = first && b.level === 1 ? 'Title' : `Heading${Math.min(4, b.level === 1 ? 1 : b.level - 1 || 1)}`;
      body.push(p(inline(b.text), `<w:pStyle w:val="${style}"/>`));
    } else if (b.type === 'para') body.push(p(inline(b.text)));
    else if (b.type === 'hr') body.push(p('', '<w:pBdr><w:bottom w:val="single" w:sz="6" w:space="1" w:color="D1D5DB"/></w:pBdr>'));
    else if (b.type === 'quote') for (const l of b.lines) body.push(p(inline(l), '<w:pStyle w:val="Quote"/>'));
    else if (b.type === 'code') {
      const ls = b.lines.length ? b.lines : [''];
      ls.forEach((l, k) => body.push(p(`<w:r><w:t xml:space="preserve">${esc(l)}</w:t></w:r>`, `<w:pStyle w:val="Code"/>${k === ls.length - 1 ? '<w:spacing w:after="160"/>' : ''}`)));
    } else if (b.type === 'list') {
      let num = 1;
      if (b.ordered) { ordered.push(ordered.length + 2); num = ordered[ordered.length - 1]; }
      for (const it of b.items) body.push(p(inline(it.text), `<w:pStyle w:val="ListParagraph"/><w:numPr><w:ilvl w:val="${it.level}"/><w:numId w:val="${it.ordered === b.ordered ? num : (it.ordered ? 2 : 1)}"/></w:numPr>`));
    } else if (b.type === 'table') {
      const cols = Math.max(...b.rows.map((r) => r.length));
      const width = Math.floor(9000 / cols);
      const rows = b.rows.map((r, ri) => `<w:tr>${ri === 0 ? '<w:trPr><w:tblHeader/></w:trPr>' : ''}${Array.from({ length: cols }, (_, ci) => `<w:tc><w:tcPr><w:tcW w:w="${width}" w:type="dxa"/>${ri === 0 ? '<w:shd w:val="clear" w:color="auto" w:fill="E8EEF7"/>' : ''}</w:tcPr>${p(inline(r[ci] || '', ri === 0 ? '<w:b/>' : ''), '<w:spacing w:after="0"/>')}</w:tc>`).join('')}</w:tr>`).join('');
      body.push(`<w:tbl><w:tblPr><w:tblStyle w:val="TableGrid"/><w:tblW w:w="5000" w:type="pct"/><w:tblLook w:val="04A0" w:firstRow="1" w:lastRow="0" w:firstColumn="0" w:lastColumn="0" w:noHBand="0" w:noVBand="1"/></w:tblPr><w:tblGrid>${Array.from({ length: cols }, () => `<w:gridCol w:w="${width}"/>`).join('')}</w:tblGrid>${rows}</w:tbl>`);
      body.push(p(''));
    }
    first = false;
  }
  if (!body.length) body.push(p(''));
  const document = `${XML_HEAD}<w:document ${W_NS}><w:body>${body.join('')}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1300" w:bottom="1440" w:left="1300" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr></w:body></w:document>`;
  const numbering = `${XML_HEAD}<w:numbering ${W_NS}><w:abstractNum w:abstractNumId="0"><w:multiLevelType w:val="hybridMultilevel"/>${lvls(false)}</w:abstractNum><w:abstractNum w:abstractNumId="1"><w:multiLevelType w:val="hybridMultilevel"/>${lvls(true)}</w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>${[2, ...ordered].filter((v, k, a) => a.indexOf(v) === k).map((id) => `<w:num w:numId="${id}"><w:abstractNumId w:val="1"/><w:lvlOverride w:ilvl="0"><w:startOverride w:val="1"/></w:lvlOverride></w:num>`).join('')}</w:numbering>`;
  return zip([
    ['[Content_Types].xml', types([
      ['/word/document.xml', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml'],
      ['/word/styles.xml', 'application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml'],
      ['/word/numbering.xml', 'application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml'],
      CORE_TYPE,
    ])],
    ['_rels/.rels', rels([['rId1', 'officeDocument', 'word/document.xml'], ['rId2', 'metadata/core-properties', 'docProps/core.xml']]).replace(`${REL}/metadata/core-properties`, 'http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties')],
    ['docProps/core.xml', core(title || '文档')],
    ['word/document.xml', document],
    ['word/styles.xml', DOCX_STYLES],
    ['word/numbering.xml', numbering],
    ['word/_rels/document.xml.rels', rels([['rIdS', 'styles', 'styles.xml'], ['rIdN', 'numbering', 'numbering.xml'], ...links.map((u, k) => [`rIdL${k + 1}`, 'hyperlink', u, true])])],
  ]);
}

// ---------- Excel ----------
const colName = (n) => { let s = ''; for (n += 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s; return s; };
const sheetName = (name, used, k) => {
  let base = String(name || `表${k + 1}`).replace(/[[\]:*?/\\]/g, ' ').trim().slice(0, 31) || `表${k + 1}`;
  let n = base;
  for (let i = 2; used.has(n.toLowerCase()); i++) n = `${base.slice(0, 28)}(${i})`;
  used.add(n.toLowerCase());
  return n;
};
const width = (v) => [...String(v ?? '')].reduce((w, c) => w + (c.charCodeAt(0) > 0x2e80 ? 2 : 1), 0);

/** sheets：[{name, rows: [[...]]}]。数字存成数字，= 开头的当公式，第一行当表头（加粗、冻结） */
function xlsx(sheets, { title } = {}) {
  const used = new Set();
  const list = (sheets.length ? sheets : [{ rows: [] }]).map((s, k) => ({ name: sheetName(s.name, used, k), rows: Array.isArray(s.rows) ? s.rows : [], header: s.header !== false }));
  const sheetXml = (s) => {
    const cols = Math.max(1, ...s.rows.map((r) => (Array.isArray(r) ? r.length : 1)));
    const widths = Array.from({ length: cols }, (_, c) => Math.min(60, Math.max(8, ...s.rows.slice(0, 200).map((r) => width(Array.isArray(r) ? r[c] : c ? '' : r) + 2))));
    const rows = s.rows.map((r, ri) => {
      const cells = (Array.isArray(r) ? r : [r]).map((v, ci) => {
        const ref = `${colName(ci)}${ri + 1}`;
        const st = ri === 0 && s.header ? ' s="1"' : '';
        if (v === null || v === undefined || v === '') return st ? `<c r="${ref}"${st}/>` : '';
        if (typeof v === 'boolean') return `<c r="${ref}" t="b"${st}><v>${v ? 1 : 0}</v></c>`;
        if (typeof v === 'number' && Number.isFinite(v)) return `<c r="${ref}"${st}><v>${v}</v></c>`;
        const t = String(v);
        if (/^=[^=]/.test(t) && !(ri === 0 && s.header)) return `<c r="${ref}"${st}><f>${esc(t.slice(1))}</f></c>`;
        if (/^-?\d+(\.\d+)?$/.test(t.trim()) && t.trim().length < 16 && !/^0\d/.test(t.trim())) return `<c r="${ref}"${st}><v>${Number(t)}</v></c>`;
        return `<c r="${ref}" t="inlineStr"${st}><is><t xml:space="preserve">${esc(t.slice(0, 32000))}</t></is></c>`;
      }).join('');
      return `<row r="${ri + 1}">${cells}</row>`;
    }).join('');
    const freeze = s.header && s.rows.length > 1 ? '<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/><selection pane="bottomLeft" activeCell="A2" sqref="A2"/>' : '';
    return `${XML_HEAD}<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="${REL}"><sheetViews><sheetView workbookViewId="0">${freeze}</sheetView></sheetViews><sheetFormatPr defaultRowHeight="15"/><cols>${widths.map((w, c) => `<col min="${c + 1}" max="${c + 1}" width="${w}" customWidth="1"/>`).join('')}</cols><sheetData>${rows}</sheetData></worksheet>`;
  };
  const styles = `${XML_HEAD}<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="${FONT_LATIN}"/><family val="2"/></font><font><b/><sz val="11"/><name val="${FONT_LATIN}"/><family val="2"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFE8EEF7"/><bgColor indexed="64"/></patternFill></fill></fills><borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border><border><left/><right/><top/><bottom style="thin"><color rgb="FF9CA3AF"/></bottom><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;
  const workbook = `${XML_HEAD}<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="${REL}"><bookViews><workbookView/></bookViews><sheets>${list.map((s, k) => `<sheet name="${esc(s.name)}" sheetId="${k + 1}" r:id="rId${k + 1}"/>`).join('')}</sheets><calcPr calcId="191029" fullCalcOnLoad="1"/></workbook>`;
  return zip([
    ['[Content_Types].xml', types([
      ['/xl/workbook.xml', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml'],
      ['/xl/styles.xml', 'application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml'],
      ...list.map((_, k) => [`/xl/worksheets/sheet${k + 1}.xml`, 'application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml']),
      CORE_TYPE,
    ])],
    ['_rels/.rels', rels([['rId1', 'officeDocument', 'xl/workbook.xml'], ['rId2', 'metadata/core-properties', 'docProps/core.xml']]).replace(`${REL}/metadata/core-properties`, 'http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties')],
    ['docProps/core.xml', core(title || '表格')],
    ['xl/workbook.xml', workbook],
    ['xl/_rels/workbook.xml.rels', rels([...list.map((_, k) => [`rId${k + 1}`, 'worksheet', `worksheets/sheet${k + 1}.xml`]), [`rId${list.length + 1}`, 'styles', 'styles.xml']])],
    ['xl/styles.xml', styles],
    ...list.map((s, k) => [`xl/worksheets/sheet${k + 1}.xml`, sheetXml(s)]),
  ]);
}

// ---------- PowerPoint ----------
const A = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"';
const P_NS = `${A} xmlns:r="${REL}" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"`;
const SLIDE = { cx: 12192000, cy: 6858000 };
const THEME = `${XML_HEAD}<a:theme ${A} name="GM"><a:themeElements><a:clrScheme name="GM"><a:dk1><a:srgbClr val="1F2937"/></a:dk1><a:lt1><a:srgbClr val="FFFFFF"/></a:lt1><a:dk2><a:srgbClr val="1E3A5F"/></a:dk2><a:lt2><a:srgbClr val="F3F4F6"/></a:lt2><a:accent1><a:srgbClr val="2F5597"/></a:accent1><a:accent2><a:srgbClr val="E07A2E"/></a:accent2><a:accent3><a:srgbClr val="3A9D6E"/></a:accent3><a:accent4><a:srgbClr val="8E5BB5"/></a:accent4><a:accent5><a:srgbClr val="C8484E"/></a:accent5><a:accent6><a:srgbClr val="2A9BB5"/></a:accent6><a:hlink><a:srgbClr val="2563EB"/></a:hlink><a:folHlink><a:srgbClr val="7C3AED"/></a:folHlink></a:clrScheme><a:fontScheme name="GM"><a:majorFont><a:latin typeface="${FONT_LATIN}"/><a:ea typeface="${FONT_EA}"/><a:cs typeface=""/></a:majorFont><a:minorFont><a:latin typeface="${FONT_LATIN}"/><a:ea typeface="${FONT_EA}"/><a:cs typeface=""/></a:minorFont></a:fontScheme><a:fmtScheme name="GM"><a:fillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:fillStyleLst><a:lnStyleLst><a:ln w="6350"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln><a:ln w="12700"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln><a:ln w="19050"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln></a:lnStyleLst><a:effectStyleLst><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle></a:effectStyleLst><a:bgFillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:bgFillStyleLst></a:fmtScheme></a:themeElements><a:objectDefaults/><a:extraClrSchemeLst/></a:theme>`;
const GROUP = '<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>';
const CLR_MAP = '<p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>';
const MASTER = `${XML_HEAD}<p:sldMaster ${P_NS}><p:cSld><p:bg><p:bgPr><a:solidFill><a:schemeClr val="bg1"/></a:solidFill><a:effectLst/></p:bgPr></p:bg><p:spTree>${GROUP}</p:spTree></p:cSld>${CLR_MAP}<p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst></p:sldMaster>`;
const LAYOUT = `${XML_HEAD}<p:sldLayout ${P_NS} type="blank" preserve="1"><p:cSld name="Blank"><p:spTree>${GROUP}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>`;

function textBox(id, name, { x, y, cx, cy }, paras, { anchor = 't' } = {}) {
  return `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${esc(name)}"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/></p:spPr><p:txBody><a:bodyPr wrap="square" lIns="91440" tIns="45720" rIns="91440" bIns="45720" anchor="${anchor}"><a:normAutofit/></a:bodyPr><a:lstStyle/>${paras}</p:txBody></p:sp>`;
}
function rect(id, { x, y, cx, cy }, color) {
  return `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="bar${id}"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:solidFill><a:srgbClr val="${color}"/></a:solidFill><a:ln><a:noFill/></a:ln></p:spPr></p:sp>`;
}
const pptRuns = (text, { size, bold, color = '1F2937' }) => spans(text).map((s) => `<a:r><a:rPr lang="zh-CN" sz="${size}"${bold || s.bold ? ' b="1"' : ''}${s.italic ? ' i="1"' : ''} dirty="0"><a:solidFill><a:srgbClr val="${s.code ? '9A3412' : color}"/></a:solidFill>${s.code ? '<a:latin typeface="Consolas"/>' : ''}</a:rPr><a:t>${esc(s.text)}</a:t></a:r>`).join('') || `<a:endParaRPr lang="zh-CN" sz="${size}"/>`;

/** slides：[{title, subtitle?, bullets?: [文字 或 {text, level}]}]。第一页只有标题和副标题时当封面 */
function pptx(slides, { title } = {}) {
  const list = slides.length ? slides : [{ title: title || '演示' }];
  const slideXml = (s, k) => {
    const shapes = [];
    const cover = k === 0 && !(s.bullets && s.bullets.length);
    if (cover) {
      shapes.push(rect(2, { x: 0, y: 0, cx: SLIDE.cx, cy: 228600 }, '2F5597'));
      shapes.push(textBox(3, 'Title', { x: 838200, y: 2286000, cx: 10515600, cy: 1371600 }, `<a:p><a:pPr algn="ctr"/>${pptRuns(s.title || title || '', { size: 4400, bold: true })}</a:p>`, { anchor: 'b' }));
      if (s.subtitle) shapes.push(textBox(4, 'Subtitle', { x: 838200, y: 3810000, cx: 10515600, cy: 1143000 }, `<a:p><a:pPr algn="ctr"/>${pptRuns(s.subtitle, { size: 2200, color: '4B5563' })}</a:p>`));
    } else {
      shapes.push(rect(2, { x: 609600, y: 457200, cx: 76200, cy: 685800 }, '2F5597'));
      shapes.push(textBox(3, 'Title', { x: 762000, y: 381000, cx: 10820400, cy: 838200 }, `<a:p>${pptRuns(s.title || '', { size: 3200, bold: true })}</a:p>`, { anchor: 'ctr' }));
      const items = (s.bullets || []).map((b) => (typeof b === 'string' ? { text: b, level: 0 } : { text: String(b.text || ''), level: Math.max(0, Math.min(2, Number(b.level) || 0)) }));
      const size = items.length > 8 ? 1600 : items.length > 5 ? 1800 : 2000;
      const paras = items.map((it) => `<a:p><a:pPr marL="${342900 + it.level * 457200}" indent="-342900"><a:spcBef><a:spcPts val="${it.level ? 300 : 900}"/></a:spcBef><a:buClr><a:srgbClr val="2F5597"/></a:buClr><a:buFont typeface="Arial"/><a:buChar char="${it.level ? '–' : '•'}"/></a:pPr>${pptRuns(it.text, { size: it.level ? size - 200 : size, color: it.level ? '4B5563' : '1F2937' })}</a:p>`).join('');
      if (paras) shapes.push(textBox(4, 'Body', { x: 762000, y: 1447800, cx: 10668000, cy: 4800600 }, paras));
      if (s.subtitle) shapes.push(textBox(5, 'Note', { x: 762000, y: 6248400, cx: 10668000, cy: 457200 }, `<a:p>${pptRuns(s.subtitle, { size: 1200, color: '6B7280' })}</a:p>`));
    }
    shapes.push(textBox(9, 'Page', { x: 10972800, y: 6324600, cx: 914400, cy: 381000 }, `<a:p><a:pPr algn="r"/>${pptRuns(String(k + 1), { size: 1100, color: '9CA3AF' })}</a:p>`));
    return `${XML_HEAD}<p:sld ${P_NS}><p:cSld><p:spTree>${GROUP}${shapes.join('')}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>`;
  };
  const presentation = `${XML_HEAD}<p:presentation ${P_NS} saveSubsetFonts="1"><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst><p:sldIdLst>${list.map((_, k) => `<p:sldId id="${256 + k}" r:id="rId${k + 3}"/>`).join('')}</p:sldIdLst><p:sldSz cx="${SLIDE.cx}" cy="${SLIDE.cy}"/><p:notesSz cx="6858000" cy="9144000"/></p:presentation>`;
  return zip([
    ['[Content_Types].xml', types([
      ['/ppt/presentation.xml', 'application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml'],
      ['/ppt/slideMasters/slideMaster1.xml', 'application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml'],
      ['/ppt/slideLayouts/slideLayout1.xml', 'application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml'],
      ['/ppt/theme/theme1.xml', 'application/vnd.openxmlformats-officedocument.theme+xml'],
      ...list.map((_, k) => [`/ppt/slides/slide${k + 1}.xml`, 'application/vnd.openxmlformats-officedocument.presentationml.slide+xml']),
      CORE_TYPE,
    ])],
    ['_rels/.rels', rels([['rId1', 'officeDocument', 'ppt/presentation.xml'], ['rId2', 'metadata/core-properties', 'docProps/core.xml']]).replace(`${REL}/metadata/core-properties`, 'http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties')],
    ['docProps/core.xml', core(title || list[0].title || '演示')],
    ['ppt/presentation.xml', presentation],
    ['ppt/_rels/presentation.xml.rels', rels([['rId1', 'slideMaster', 'slideMasters/slideMaster1.xml'], ['rId2', 'theme', 'theme/theme1.xml'], ...list.map((_, k) => [`rId${k + 3}`, 'slide', `slides/slide${k + 1}.xml`])])],
    ['ppt/slideMasters/slideMaster1.xml', MASTER],
    ['ppt/slideMasters/_rels/slideMaster1.xml.rels', rels([['rId1', 'slideLayout', '../slideLayouts/slideLayout1.xml'], ['rId2', 'theme', '../theme/theme1.xml']])],
    ['ppt/slideLayouts/slideLayout1.xml', LAYOUT],
    ['ppt/slideLayouts/_rels/slideLayout1.xml.rels', rels([['rId1', 'slideMaster', '../slideMasters/slideMaster1.xml']])],
    ['ppt/theme/theme1.xml', THEME],
    ...list.flatMap((s, k) => [
      [`ppt/slides/slide${k + 1}.xml`, slideXml(s, k)],
      [`ppt/slides/_rels/slide${k + 1}.xml.rels`, rels([['rId1', 'slideLayout', '../slideLayouts/slideLayout1.xml']])],
    ]),
  ]);
}

// ---------- PDF 用的 HTML ----------
function html(markdown, { title } = {}) {
  const inline = (t) => spans(t).map((s) => {
    const x = esc(s.text).replace(/\n/g, '<br>');
    if (s.link) return `<a href="${esc(s.link)}">${x}</a>`;
    if (s.code) return `<code>${x}</code>`;
    if (s.bold) return `<strong>${x}</strong>`;
    if (s.italic) return `<em>${x}</em>`;
    return x;
  }).join('');
  const body = blocks(markdown).map((b) => {
    if (b.type === 'heading') return `<h${b.level}>${inline(b.text)}</h${b.level}>`;
    if (b.type === 'para') return `<p>${inline(b.text)}</p>`;
    if (b.type === 'hr') return '<hr>';
    if (b.type === 'quote') return `<blockquote>${b.lines.map((l) => `<p>${inline(l)}</p>`).join('')}</blockquote>`;
    if (b.type === 'code') return `<pre><code>${esc(b.lines.join('\n'))}</code></pre>`;
    if (b.type === 'list') { const tag = b.ordered ? 'ol' : 'ul'; return `<${tag}>${b.items.map((it) => `<li${it.level ? ` style="margin-left:${it.level * 1.4}em"` : ''}>${inline(it.text)}</li>`).join('')}</${tag}>`; }
    if (b.type === 'table') return `<table><thead><tr>${b.rows[0].map((c) => `<th>${inline(c)}</th>`).join('')}</tr></thead><tbody>${b.rows.slice(1).map((r) => `<tr>${b.rows[0].map((_, i) => `<td>${inline(r[i] || '')}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
    return '';
  }).join('\n');
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>${esc(title || '文档')}</title><style>
@page { size: A4; margin: 20mm 18mm; }
body { font-family: "Microsoft YaHei", "PingFang SC", "Noto Sans CJK SC", "Source Han Sans SC", "WenQuanYi Micro Hei", sans-serif; font-size: 10.5pt; line-height: 1.7; color: #1f2937; }
h1 { font-size: 20pt; border-bottom: 2px solid #2f5597; padding-bottom: 6px; margin: 0 0 14px; }
h2 { font-size: 15pt; color: #2f5597; margin: 20px 0 8px; } h3 { font-size: 12.5pt; color: #2f5597; margin: 16px 0 6px; } h4, h5, h6 { font-size: 11pt; margin: 12px 0 4px; }
p { margin: 0 0 8px; } ul, ol { margin: 0 0 8px; padding-left: 1.6em; } li { margin: 2px 0; }
blockquote { margin: 0 0 8px; padding: 2px 12px; border-left: 4px solid #c7d2e0; color: #4b5563; }
code { font-family: Consolas, "Courier New", monospace; background: #f3f4f6; padding: 0 3px; border-radius: 3px; font-size: 9.5pt; }
pre { background: #f3f4f6; padding: 10px 12px; border-radius: 4px; white-space: pre-wrap; word-break: break-all; } pre code { background: none; padding: 0; }
table { border-collapse: collapse; width: 100%; margin: 0 0 10px; font-size: 9.5pt; page-break-inside: auto; } tr { page-break-inside: avoid; }
th, td { border: 1px solid #bfc5ce; padding: 4px 7px; text-align: left; vertical-align: top; } th { background: #e8eef7; }
hr { border: 0; border-top: 1px solid #d1d5db; margin: 14px 0; } a { color: #2563eb; }
</style></head><body>${body}</body></html>`;
}

module.exports = { zip, crc32, blocks, spans, plain, docx, xlsx, pptx, html, colName };
