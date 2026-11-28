// 语音输入：按一下“语音”开始听，说的话一边说一边变成字填进输入框；再按一下、或停顿一会儿就停。
// 用的是浏览器自带的语音识别（Chrome / Edge / Safari 有，Firefox 没有）；浏览器没有时这个按钮不出现。
// 注意：Chrome、Edge 的语音识别是把声音交给浏览器厂商的服务器转成字的，这一点由浏览器决定，不经过我们的服务器。
export function setupMic({ button, input, fit = () => {}, note = () => {} }) {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!button || !SR) return;
  button.hidden = false;
  let rec = null;
  let base = ''; // 开始说之前输入框里已有的字
  let finalText = '';
  const label = button.querySelector('b');

  function show(listening) {
    button.classList.toggle('on', listening);
    button.setAttribute('aria-pressed', listening ? 'true' : 'false');
    if (label) label.textContent = listening ? '在听…' : '语音';
    document.getElementById('inputBox')?.classList.toggle('listening', listening);
  }
  function stop() { if (rec) try { rec.stop(); } catch { /* 已经停了 */ } }
  function start() {
    rec = new SR();
    rec.lang = document.documentElement.lang || 'zh-CN';
    rec.interimResults = true;
    rec.continuous = true;
    base = input.value && !/\s$/.test(input.value) ? `${input.value}` : input.value;
    finalText = '';
    rec.onresult = (e) => {
      let interim = '';
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const r = e.results[i];
        if (r.isFinal) finalText += r[0].transcript;
        else interim += r[0].transcript;
      }
      input.value = base + finalText + interim;
      fit();
    };
    rec.onerror = (e) => {
      const why = {
        'not-allowed': '没有麦克风权限：在浏览器地址栏左边允许这个网站用麦克风',
        'service-not-allowed': '这个浏览器不让用语音识别',
        'audio-capture': '找不到麦克风',
        network: '语音识别连不上（浏览器的识别服务要联网）',
      }[e.error];
      if (why) note(why);
    };
    rec.onend = () => { rec = null; show(false); input.focus(); };
    try { rec.start(); show(true); } catch { rec = null; show(false); }
  }
  button.addEventListener('click', () => (rec ? stop() : start()));
  // 发出去的时候还在听，就停下
  input.form?.addEventListener('submit', stop);
}
