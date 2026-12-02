// 中枢（文件夹 = 1 颗独立大脑）与会话（同一中枢下共用 1 颗大脑的多个对话窗）
const $ = (id) => document.getElementById(id);

export function setupSessions({ el, syncPhoneNav, defaultName, onHistory = () => {} }) {
  async function jsonApi(path, body) {
    const res = await fetch(path, body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || `请求失败 ${res.status}`);
    return data;
  }
  const hubApi = jsonApi;

  let lastHubs = null;
  let curThreads = [];
  let folderOpen = true; // 当前中枢文件夹是否展开

  function sessionAge(at) {
    const d = Math.floor((Date.now() - at) / 86400000);
    return d < 1 ? '今天开始' : `${d} 天前开始`;
  }

  async function refreshThreads() {
    try {
      const r = await jsonApi('/api/threads');
      curThreads = Array.isArray(r.threads) ? r.threads : [];
      if (lastHubs) renderSessions(lastHubs, { keepThreads: true });
    } catch { /* 老后端或离线时忽略 */ }
  }

  function buildThreadTree() {
    const ul = el('ul', undefined, 'thread-list');
    ul.setAttribute('role', 'list');
    for (const t of curThreads) {
      const item = el('li', undefined, t.active ? 'thread-item active' : 'thread-item');
      item.tabIndex = 0;
      item.setAttribute('role', 'button');
      if (t.active) item.setAttribute('aria-current', 'true');

      const dot = el('span', '◇', 'thread-ico');
      const title = el('span', t.name || (t.main ? '主会话' : '新会话'), 'thread-name');
      item.append(dot, title);

      const ren = el('button', '✎', 'del ren');
      ren.type = 'button';
      ren.title = '改这个会话的名字';
      ren.setAttribute('aria-label', `改名：${t.name || '这个会话'}`);
      const startRename = (e) => {
        e.stopPropagation();
        const input = el('input');
        input.className = 'ren-input';
        input.maxLength = 24;
        input.value = t.name || '';
        input.placeholder = '会话名字';
        let done = false;
        const finish = async (save) => {
          if (done) return;
          done = true;
          const name = input.value.trim();
          if (!save || name === (t.name || '')) { input.replaceWith(title); return; }
          input.disabled = true;
          try {
            const r = await jsonApi('/api/threads/rename', { id: t.id, name });
            curThreads = r.threads || curThreads;
            if (lastHubs) renderSessions(lastHubs, { keepThreads: true });
          } catch (err) { alert(err.message); input.replaceWith(title); }
        };
        input.onclick = (ev) => ev.stopPropagation();
        input.onkeydown = (ev) => { ev.stopPropagation(); if (ev.key === 'Enter') { ev.preventDefault(); finish(true); } if (ev.key === 'Escape') { ev.preventDefault(); finish(false); } };
        input.onblur = () => finish(true);
        title.replaceWith(input);
        input.focus();
        input.select();
      };
      ren.onclick = startRename;
      title.ondblclick = startRename;
      item.append(ren);

      if (!t.main) {
        const del = el('button', '×', 'del');
        del.type = 'button';
        del.title = '删除这个会话';
        del.setAttribute('aria-label', `删除${t.name || '这个会话'}`);
        del.onclick = async (e) => {
          e.stopPropagation();
          if (!confirm(`删除会话「${t.name || '未命名'}」？不会删掉大脑里已记住的记忆。`)) return;
          try {
            const r = await jsonApi('/api/threads/delete', { id: t.id });
            curThreads = r.threads || [];
            if (r.history) onHistory(r.history);
            if (lastHubs) renderSessions(lastHubs, { keepThreads: true });
          } catch (err) { alert(err.message); }
        };
        item.append(del);
      }

      const pick = async () => {
        if (t.active) { toggleSessions(false); return; }
        item.classList.add('going');
        try {
          const r = await jsonApi('/api/threads/switch', { id: t.id });
          curThreads = r.threads || curThreads;
          onHistory(r.history || []);
          if (lastHubs) renderSessions(lastHubs, { keepThreads: true });
          toggleSessions(false);
        } catch (err) { alert(err.message); item.classList.remove('going'); }
      };
      item.onclick = pick;
      item.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(); } };
      ul.append(item);
    }

    const addLi = el('li', undefined, 'thread-add-row');
    const addBtn = el('button', '+ 新建会话（共用此脑）', 'thread-add');
    addBtn.type = 'button';
    addBtn.onclick = async (e) => {
      e.stopPropagation();
      addBtn.disabled = true;
      try {
        const r = await jsonApi('/api/threads', {});
        curThreads = r.threads || [];
        onHistory(r.history || []);
        if (lastHubs) renderSessions(lastHubs, { keepThreads: true });
        toggleSessions(false);
      } catch (err) { alert(err.message); }
      finally { addBtn.disabled = false; }
    };
    addLi.append(addBtn);
    ul.append(addLi);
    return ul;
  }

  function renderSessions(list, { keepThreads = false, singleHub = false } = {}) {
    lastHubs = list;
    $('sessionList').replaceChildren(...list.map((s) => {
      const folder = el('li', undefined, s.current ? 'hub-folder current' : 'hub-folder');
      const head = el('div', undefined, s.paused ? 'session paused' : 'session');
      head.tabIndex = 0;
      head.setAttribute('role', 'button');
      if (s.current) head.setAttribute('aria-current', 'true');

      const foldBtn = el('span', s.current ? (folderOpen ? '▾' : '▸') : '▸', 'hub-caret');
      const who = el('span', undefined, 'who');
      const title = el('b', s.name || (s.id === 'main' || s.main ? defaultName() : '未命名中枢'));
      const subText = s.current
        ? `当前中枢 · 共用 1 脑${curThreads.length ? ` · ${curThreads.length} 会话` : ''}`
        : `${s.paused ? '暂停中' : sessionAge(s.createdAt)}`;
      who.append(title, el('small', subText));
      head.append(foldBtn, who);

      if (!singleHub) {
        const ren = el('button', '✎', 'del ren');
        ren.type = 'button';
        ren.title = '改这个中枢的名字';
        ren.setAttribute('aria-label', `改名：${s.name || '这个中枢'}`);
        const startRename = (e) => {
          e.stopPropagation();
          const input = el('input');
          input.className = 'ren-input';
          input.maxLength = 20;
          input.value = s.name || '';
          input.placeholder = '中枢的名字（空着就用默认的）';
          input.setAttribute('aria-label', '中枢的名字');
          let done = false;
          const finish = async (save) => {
            if (done) return;
            done = true;
            const name = input.value.trim();
            if (!save || name === (s.name || '')) { input.replaceWith(title); return; }
            input.disabled = true;
            try { renderSessions((await hubApi('/hub/rename', { id: s.id, name })).sessions, { keepThreads: true }); } catch (err) { alert(err.message); input.replaceWith(title); }
          };
          input.onclick = (ev) => ev.stopPropagation();
          input.onkeydown = (ev) => { ev.stopPropagation(); if (ev.key === 'Enter') { ev.preventDefault(); finish(true); } if (ev.key === 'Escape') { ev.preventDefault(); finish(false); } };
          input.onblur = () => finish(true);
          title.replaceWith(input);
          input.focus();
          input.select();
        };
        ren.onclick = startRename;
        title.ondblclick = startRename;
        head.append(ren);
        if (s.ownApi) head.append(el('span', '单独 API', 'tag'));
        const pause = el('button', s.paused ? '▶' : '⏸', s.paused ? 'del pause on' : 'del pause');
        pause.type = 'button';
        pause.title = s.paused ? '继续这个中枢' : '暂停这个中枢（不再花 token）';
        pause.setAttribute('aria-label', `${s.paused ? '继续' : '暂停'}${s.name || '这个中枢'}`);
        pause.onclick = async (e) => {
          e.stopPropagation();
          if (!s.paused && !confirm(`暂停中枢「${s.name || '未命名'}」？暂停期间这颗大脑不在场：不说话、不想事、不睡觉，也不再用 API。随时可以继续。`)) return;
          pause.disabled = true;
          try {
            const r = await hubApi(s.paused ? '/hub/resume' : '/hub/pause', { id: s.id });
            if (s.current) setTimeout(() => location.reload(), s.paused ? 1500 : 0); else renderSessions(r.sessions, { keepThreads: true });
          } catch (err) { alert(err.message); pause.disabled = false; }
        };
        head.append(pause);
        if (s.id !== 'main' && !s.main) {
          const del = el('button', '×', 'del');
          del.type = 'button';
          del.title = '删除这个中枢';
          del.setAttribute('aria-label', `删除${s.name || '这个中枢'}`);
          del.onclick = async (e) => {
            e.stopPropagation();
            if (!confirm(`删除中枢「${s.name || '未命名'}」？它会停下、从列表里拿掉；记忆不会真的抹掉，还留在数据库里。`)) return;
            try {
              const r = await hubApi('/hub/delete', { id: s.id });
              if (s.current) location.reload(); else renderSessions(r.sessions, { keepThreads: true });
            } catch (err) { alert(err.message); }
          };
          head.append(del);
        }
      }

      const go = async () => {
        if (s.current) {
          folderOpen = !folderOpen;
          renderSessions(list, { keepThreads: true, singleHub });
          return;
        }
        head.classList.add('going');
        try { await hubApi('/hub/switch', { id: s.id }); location.reload(); } catch (err) { alert(err.message); head.classList.remove('going'); }
      };
      head.onclick = go;
      head.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(); } };

      folder.append(head);
      if (s.current && folderOpen) folder.append(buildThreadTree());
      return folder;
    }));
    if (!keepThreads) refreshThreads();
  }

  function renderSingleHub() {
    renderSessions([{ id: 'main', name: defaultName(), createdAt: Date.now(), paused: false, current: true, main: true }], { singleHub: true });
  }

  function toggleSessions(open) {
    document.body.classList.toggle('show-list', open);
    if (open) document.body.classList.remove('show-summary');
    syncPhoneNav();
    if (open) {
      hubApi('/hub/sessions').then((r) => renderSessions(r.sessions)).catch(() => renderSingleHub());
    }
  }

  return { hubApi, renderSessions, renderSingleHub, refreshThreads, toggleSessions };
}
