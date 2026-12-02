// 「资料」页：它交给你的文件、你放进资料库的文件、它定好的事。还有聊天里的文件卡片
const el = (tag, text, cls) => {
  const e = document.createElement(tag);
  if (text != null) e.textContent = text;
  if (cls) e.className = cls;
  return e;
};
const sizeText = (n) => (n < 1024 ? `${n} B` : n < 1048576 ? `${Math.round(n / 1024)} KB` : `${(n / 1048576).toFixed(1)} MB`);
const TAG = { docx: 'DOC', xlsx: 'XLS', pptx: 'PPT', pdf: 'PDF', csv: 'CSV', json: 'JSON', md: 'MD', txt: 'TXT', svg: 'SVG', html: 'HTM', tsv: 'CSV' };
const extOf = (name) => (String(name).match(/\.([a-z0-9]+)$/i) || [])[1]?.toLowerCase() || '';
const pad = (n) => String(n).padStart(2, '0');
const when = (at) => { const d = new Date(at); return `${d.getMonth() + 1}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`; };

/** 它交来的一个文件：点了就下载 */
export function madeCard(f) {
  const ext = extOf(f.name);
  const a = el('a', undefined, `made-card ext-${ext}`);
  a.href = `/api/made/${encodeURIComponent(f.id)}`;
  a.download = f.name;
  a.title = `下载《${f.name}》`;
  a.append(el('span', TAG[ext] || 'FILE', 'made-tag'));
  const info = el('span', undefined, 'made-info');
  info.append(el('b', f.name), el('small', [f.kind, f.size ? sizeText(f.size) : ''].filter(Boolean).join(' · ')));
  a.append(info, el('span', '下载 ↓', 'made-get'));
  return a;
}

/** 资料页。api、addNotice 从 brain.js 传进来；upload(file) 读成 base64 交上去 */
export function createFilesPage({ api, $, upload, onError }) {
  let loading = false;
  const box = (title, hint, body) => {
    const sec = el('section', undefined, 'pref-group files-group');
    sec.append(el('h3', title));
    const card = el('div', undefined, 'pref-card');
    card.append(body);
    sec.append(card);
    if (hint) sec.append(el('p', hint, 'hint group-foot'));
    return sec;
  };
  const empty = (text) => el('p', text, 'hint files-empty');

  function madeList(files) {
    if (!files.length) return empty('它还没交过文件。按「工作」让它整理资料、写文档，或者直接让它“做成 Word / 表格 / PPT”。');
    const list = el('div', undefined, 'files-made');
    for (const f of files) {
      const row = el('div', undefined, 'files-row');
      row.append(madeCard(f), el('time', when(f.at), 'files-when'));
      if (f.about) row.title = f.about;
      list.append(row);
    }
    return list;
  }

  function libraryList(files) {
    const wrap = el('div');
    const bar = el('div', undefined, 'files-bar');
    const add = el('button', '+ 放文件进来', 'qbtn');
    add.type = 'button';
    const input = el('input');
    input.type = 'file';
    input.multiple = true;
    input.hidden = true;
    input.accept = '.txt,.md,.markdown,.pdf,.docx,.csv,.tsv,.json,.xlsx';
    add.onclick = () => input.click();
    input.onchange = async () => {
      const chosen = [...input.files];
      input.value = '';
      add.disabled = true;
      for (const file of chosen) {
        add.textContent = `读取《${file.name}》…`;
        try { await upload(file); } catch (err) { onError(`《${file.name}》放不进来：${err.message}`); }
      }
      add.disabled = false;
      add.textContent = '+ 放文件进来';
      load();
    };
    bar.append(add, input, el('span', 'txt、md、pdf、docx、csv、json、xlsx，每个最多 8MB', 'hint'));
    wrap.append(bar);
    if (!files.length) { wrap.append(empty('资料库是空的。你在聊天里发过的文件、在这里放进来的文件，它以后都能翻出来用。')); return wrap; }
    const list = el('ul', undefined, 'files-lib');
    for (const f of files) {
      const li = el('li');
      li.append(el('span', TAG[extOf(f.name)] || 'TXT', 'made-tag'));
      const info = el('span', undefined, 'made-info');
      info.append(el('b', f.name), el('small', `${f.chars.toLocaleString()} 字${f.cut ? '（太长，只留了前面）' : ''} · ${when(f.at)} · ${f.id}`));
      const del = el('button', '删掉', 'qbtn files-del');
      del.type = 'button';
      del.onclick = async () => {
        if (!confirm(`从资料库里删掉《${f.name}》？它以后就读不到它了（聊天记录里的名字还在）。`)) return;
        try { await api('/api/library/delete', { id: f.id }); load(); } catch (err) { onError(err.message); }
      };
      li.append(info, del);
      list.append(li);
    }
    wrap.append(list);
    return wrap;
  }

  function scheduleList(items) {
    if (!items.length) return empty('还没有定好的事。跟它说“明早八点提醒我……”“每天晚上九点帮我看看……”，它会自己定下来。');
    const list = el('ul', undefined, 'files-sched');
    for (const x of items) {
      const li = el('li');
      const head = el('div', undefined, 'sched-when');
      head.append(el('b', x.when), x.repeat ? el('span', x.repeat, 'msg-tag') : '', el('span', x.task ? '去做' : '提醒', `msg-tag${x.task ? ' task' : ''}`));
      const cancel = el('button', '取消', 'qbtn files-del');
      cancel.type = 'button';
      cancel.onclick = async () => {
        if (!confirm(`取消这件定好的事？\n${x.what}`)) return;
        try { await api('/api/schedule/cancel', { id: x.id }); load(); } catch (err) { onError(err.message); }
      };
      li.append(head, el('p', x.what, 'sched-what'), cancel);
      list.append(li);
    }
    return list;
  }

  async function load() {
    if (loading) return;
    loading = true;
    try {
      const [made, lib, sched] = await Promise.all([api('/api/made'), api('/api/library'), api('/api/schedule')]);
      $('filesBody').replaceChildren(
        box(`它交给你的文件 · ${made.files.length}`, '工作时、或你让它做成文件时交来的。点一下下载', madeList(made.files)),
        box(`定好的事 · ${sched.items.length}`, '时间按你这边的钟。到点了它会被叫起来去做，做完主动告诉你', scheduleList(sched.items)),
        box(`资料库 · ${lib.files.length}`, '你发给它的所有文件。它回答问题、写东西时会自己来这里翻', libraryList(lib.files)),
      );
    } catch (err) {
      $('filesBody').replaceChildren(empty(`读不出来：${err.message}`));
    } finally {
      loading = false;
    }
  }
  return { load, isOpen: () => $('files').open };
}
