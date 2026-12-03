'use strict';

/*
 * Simple Serial Monitor — renderer.
 * Talks to the main process only through window.monitor (preload bridge).
 * Incoming data never becomes markup: every byte reaches the DOM through
 * Text nodes (createTextNode / appendData / textContent).
 */
(() => {
  const api = window.monitor;
  const $ = (id) => document.getElementById(id);

  // ── Constants ────────────────────────────────────────────
  const PREF_KEY = 'ssm.prefs.v1';
  const HIST_KEY = 'ssm.history.v1';
  const HISTORY_MAX = 50;
  const MAX_LINE_CHARS = 2000;      // force-wrap runaway lines without newline
  const HEX_PER_LINE = 16;
  const BIN_PER_LINE = 8;
  const PORT_POLL_MS = 3000;
  const ERROR_DEDUPE_MS = 3000;
  const MAX_TX_CHARS = 65536;

  const PARITY_LETTER = { none: 'N', even: 'E', odd: 'O', mark: 'M', space: 'S' };
  const STATE_LABEL = {
    disconnected: '未接続',
    connecting: '接続中…',
    connected: '接続済み',
    reconnecting: '再接続待ち…'
  };
  const FORMAT_LABEL = { text: 'テキスト', hex: 'HEX', binary: 'BIN' };

  const DEFAULTS = {
    mode: 'serial',
    path: '',
    baudRate: 115200,
    dataBits: 8,
    stopBits: 1,
    parity: 'none',
    dtr: true,
    rts: true,
    autoReconnect: false,
    host: '',
    tcpPort: 23,
    timestamps: true,
    autoScroll: true,
    echo: true,
    wrap: true,
    rxFormat: 'text',
    txEncoding: 'text',
    lineEnding: 'lf',
    maxLines: 5000,
    theme: 'auto',
    detailsOpen: false
  };

  // ── Preferences (localStorage, best effort) ──────────────
  function loadJSON(key) {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  }
  function saveJSON(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* storage unavailable */ }
  }

  function sanitizePrefs(p) {
    const out = { ...DEFAULTS };
    if (!p || typeof p !== 'object') return out;
    const pick = (k, ok) => { if (k in p && ok(p[k])) out[k] = p[k]; };
    const isBool = (v) => typeof v === 'boolean';
    pick('mode', (v) => v === 'serial' || v === 'tcp');
    pick('path', (v) => typeof v === 'string' && v.length < 256);
    pick('baudRate', (v) => Number.isInteger(v) && v > 0 && v <= 20000000);
    pick('dataBits', (v) => [5, 6, 7, 8].includes(v));
    pick('stopBits', (v) => [1, 1.5, 2].includes(v));
    pick('parity', (v) => v in PARITY_LETTER);
    pick('dtr', isBool);
    pick('rts', isBool);
    pick('autoReconnect', isBool);
    pick('host', (v) => typeof v === 'string' && v.length < 256);
    pick('tcpPort', (v) => Number.isInteger(v) && v > 0 && v < 65536);
    pick('timestamps', isBool);
    pick('autoScroll', isBool);
    pick('echo', isBool);
    pick('wrap', isBool);
    pick('rxFormat', (v) => v in FORMAT_LABEL);
    pick('txEncoding', (v) => v === 'text' || v === 'hex' || v === 'binary');
    pick('lineEnding', (v) => ['none', 'lf', 'cr', 'crlf'].includes(v));
    pick('maxLines', (v) => [1000, 5000, 20000, 50000].includes(v));
    pick('theme', (v) => ['auto', 'dark', 'light'].includes(v));
    pick('detailsOpen', isBool);
    return out;
  }

  const prefs = sanitizePrefs(loadJSON(PREF_KEY));
  let saveTimer = 0;
  function savePrefs() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => saveJSON(PREF_KEY, prefs), 250);
  }
  function setPref(key, value) {
    prefs[key] = value;
    savePrefs();
  }

  // ── Elements ─────────────────────────────────────────────
  const el = {
    app: $('app'),
    modeRadios: document.querySelectorAll('input[name="mode"]'),
    serialFields: $('serialFields'),
    tcpFields: $('tcpFields'),
    port: $('portSelect'),
    refresh: $('refreshPorts'),
    baudSelect: $('baudSelect'),
    baudCustom: $('baudCustom'),
    baudField: $('baudField'),
    host: $('hostInput'),
    tcpPort: $('tcpPortInput'),
    detailsToggle: $('detailsToggle'),
    detailSummary: $('detailSummary'),
    details: $('details'),
    dataBits: $('dataBits'),
    parity: $('parity'),
    stopBits: $('stopBits'),
    dtr: $('dtr'),
    rts: $('rts'),
    autoReconnect: $('autoReconnect'),
    connect: $('connectBtn'),
    connectLabel: $('connectLabel'),
    connectIcon: $('connectIcon'),
    rxRadios: document.querySelectorAll('input[name="rxFormat"]'),
    togTimestamps: $('togTimestamps'),
    togAutoScroll: $('togAutoScroll'),
    togEcho: $('togEcho'),
    togWrap: $('togWrap'),
    logBtn: $('logBtn'),
    logBtnIcon: $('logBtnIcon'),
    clear: $('clearBtn'),
    newWindow: $('newWindowBtn'),
    more: $('moreBtn'),
    alert: $('alert'),
    alertText: $('alertText'),
    alertClose: $('alertClose'),
    log: $('log'),
    logInner: $('logInner'),
    empty: $('empty'),
    emptyTitle: $('emptyTitle'),
    emptyBody: $('emptyBody'),
    jump: $('jumpBtn'),
    jumpLabel: $('jumpLabel'),
    sendForm: $('sendForm'),
    txHint: $('txHint'),
    txEncoding: $('txEncoding'),
    txInput: $('txInput'),
    lineEnding: $('lineEnding'),
    send: $('sendBtn'),
    ctrlBtns: document.querySelectorAll('.ctrl-btn'),
    stateText: $('stateText'),
    targetText: $('targetText'),
    statusText: $('statusText'),
    rxCount: $('rxCount'),
    txCount: $('txCount'),
    ledRx: $('ledRx'),
    ledTx: $('ledTx'),
    loggingText: $('loggingText'),
    pop: $('optionsPop'),
    maxLines: $('maxLines'),
    theme: $('themeSelect'),
    clearHistory: $('clearHistoryBtn'),
    announcer: $('announcer')
  };

  // ── Runtime state ────────────────────────────────────────
  const S = {
    conn: 'disconnected',
    stateSeq: 0,
    busy: false,
    target: null,        // options of the last connect attempt
    logging: null,       // log file path or null
    loggingBusy: false,
    ports: [],
    portSig: null,
    portsLoaded: false,
    refreshing: null,    // in-flight listPorts promise
    pendingSelect: null, // path requested by a 'port-selected' event
    rxBytes: 0,
    txBytes: 0,
    history: [],
    histIdx: -1,
    histDraft: '',
    lastError: { msg: '', at: 0 }
  };

  {
    const h = loadJSON(HIST_KEY);
    if (Array.isArray(h)) {
      S.history = h.filter((e) => e && typeof e.text === 'string' && ['text', 'hex', 'binary'].includes(e.enc))
        .slice(-HISTORY_MAX);
    }
  }

  // ── Small helpers ────────────────────────────────────────
  const pad2 = (n) => (n < 10 ? '0' : '') + n;
  function fmtTime(ms) {
    const d = new Date(ms);
    const m = d.getMilliseconds();
    return `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}.${m < 10 ? '00' : m < 100 ? '0' : ''}${m} `;
  }
  function fmtBytes(n) {
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10240 ? 2 : 1)} KB`;
    if (n < 1024 * 1024 * 1024) return `${(n / 1048576).toFixed(2)} MB`;
    return `${(n / 1073741824).toFixed(2)} GB`;
  }
  function frameSummary() {
    return `${prefs.dataBits}${PARITY_LETTER[prefs.parity]}${prefs.stopBits}`;
  }
  function baseName(p) {
    return String(p).split(/[\\/]/).pop();
  }

  let announceTimer = 0;
  function announce(msg) {
    el.announcer.textContent = '';
    clearTimeout(announceTimer);
    announceTimer = setTimeout(() => { el.announcer.textContent = msg; }, 30);
  }

  let statusTimer = 0;
  function setStatus(msg, { sticky = false } = {}) {
    el.statusText.textContent = msg || '';
    el.statusText.title = msg || '';
    clearTimeout(statusTimer);
    if (msg && !sticky) {
      statusTimer = setTimeout(() => {
        if (el.statusText.textContent === msg) { el.statusText.textContent = ''; el.statusText.title = ''; }
      }, 6000);
    }
  }

  /** Strip the Electron IPC wrapper and generic "Error:" prefixes. */
  function cleanMessage(e) {
    let m = '';
    if (typeof e === 'string') m = e;
    else if (e && typeof e.message === 'string') m = e.message;
    else if (e != null) m = String(e);
    m = m.replace(/^Error invoking remote method '[^']*':\s*/i, '');
    m = m.replace(/^(?:(?:[A-Z][A-Za-z]*)?Error:\s*)+/, '');
    return m.trim() || '不明なエラーが発生しました。';
  }

  /** Add a plain-language explanation for common transport failures. */
  function explain(m) {
    const t = S.target;
    const has = (re) => re.test(m);
    if (/[ぁ-んァ-ヶ一-龠]/.test(m)) return m; // already localized by the backend
    if (t && t.mode === 'serial') {
      if (has(/file not found|cannot find|no such file|ENOENT|does not exist|not found|unknown error code 2\b/i)) {
        return `${t.path} が見つかりません。デバイスを接続してポート一覧を更新するか、TCP を選択してください。(${m})`;
      }
      if (has(/access denied|EACCES|EBUSY|resource busy|in use|unknown error code 5\b/i)) {
        return `${t.path} を開けません。別のアプリが使用中の可能性があります。(${m})`;
      }
    }
    if (t && t.mode === 'tcp') {
      const where = `${t.host}:${t.port}`;
      if (has(/ECONNREFUSED/)) return `${where} に接続できません (拒否されました)。相手側が待ち受けているか確認してください。(${m})`;
      if (has(/ENOTFOUND|EAI_AGAIN/)) return `ホスト名 ${t.host} を解決できません。(${m})`;
      if (has(/EHOSTUNREACH|ENETUNREACH/)) return `${where} に到達できません。ネットワークを確認してください。(${m})`;
      if (has(/ECONNRESET/)) return `${where} との接続がリセットされました。(${m})`;
    }
    if (has(/ETIMEDOUT|timed? ?out/i)) return `タイムアウトしました。(${m})`;
    return m;
  }

  function isDuplicateError(msg) {
    const now = Date.now();
    const same = S.lastError.msg === msg;
    // identical failures repeat on every retry while reconnecting: report once
    if (same && (now - S.lastError.at < ERROR_DEDUPE_MS || S.conn === 'reconnecting')) {
      S.lastError.at = now;
      return true;
    }
    S.lastError = { msg, at: now };
    return false;
  }

  function showError(e, { log = true } = {}) {
    const msg = explain(cleanMessage(e));
    if (isDuplicateError(msg)) return;
    el.alertText.textContent = msg;
    el.alert.hidden = false;
    if (log) LOG.sys(msg, 'err');
  }
  function hideAlert() { el.alert.hidden = true; }

  // ─────────────────────────────────────────────────────────
  // Log engine
  //   Model → batched DOM commit on requestAnimationFrame.
  //   Each direction owns a streaming TextDecoder and an "open" line that
  //   keeps receiving text until a CR, LF or CRLF arrives.
  // ─────────────────────────────────────────────────────────
  const HEX = Array.from({ length: 256 }, (_, i) => i.toString(16).toUpperCase().padStart(2, '0'));
  const BIN = Array.from({ length: 256 }, (_, i) => i.toString(2).padStart(8, '0'));
  // C0 controls (except TAB) and DEL → visible Unicode control pictures.
  const CTRL_RE = /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g;
  const ctrlPicture = (c) => {
    const code = c.charCodeAt(0);
    return String.fromCharCode(code === 0x7f ? 0x2421 : 0x2400 + code);
  };
  const NEWLINE_RE = /\r\n|\r|\n/g;

  const LOG = (() => {
    let lines = [];          // committed records, DOM order
    let fresh = [];          // records awaiting DOM creation
    const dirty = new Set(); // committed records with pending appended text
    let gen = 0;             // bumps on clear; stale records are ignored
    let queued = false;
    let unseen = 0;
    let pinned = true;       // viewport is at (or near) the bottom
    let selecting = false;   // pointer held down inside the log

    const dirs = { rx: newDirState(), tx: newDirState() };

    function newDirState() {
      return { dec: new TextDecoder('utf-8'), open: null, cr: false };
    }

    function newRecord(dir, kind, time, cont) {
      const r = { dir, kind, time, text: '', pend: '', len: 0, bytes: 0, cont: !!cont, gen, el: null, node: null, dead: false };
      fresh.push(r);
      if (fresh.length > prefs.maxLines) {
        const drop = fresh.splice(0, fresh.length - prefs.maxLines);
        for (const d of drop) d.dead = true;
      }
      schedule();
      return r;
    }

    function liveOpen(ds) {
      const r = ds.open;
      return r && !r.dead && r.gen === gen ? r : null;
    }

    function appendTo(r, s) {
      if (!s) return;
      if (r.node) { r.pend += s; dirty.add(r); } else { r.text += s; }
      r.len += s.length;
    }

    // Append text (no newlines) to the direction's open line.
    function putText(ds, dir, s, time) {
      s = s.replace(CTRL_RE, ctrlPicture);
      while (s.length) {
        let r = liveOpen(ds);
        let cont = false;
        if (r && r.len >= MAX_LINE_CHARS) { ds.open = null; r = null; cont = true; }
        if (!r) r = ds.open = newRecord(dir, 'data', time, cont);
        const room = MAX_LINE_CHARS - r.len;
        const piece = s.length > room ? s.slice(0, room) : s;
        appendTo(r, piece);
        s = s.slice(piece.length);
      }
    }

    function feedText(dir, str, time) {
      const ds = dirs[dir];
      if (!str) return;
      let i = 0;
      if (ds.cr) {
        ds.cr = false;
        if (str.charCodeAt(0) === 10) i = 1; // LF completing a CRLF split across chunks
      }
      NEWLINE_RE.lastIndex = i;
      let m;
      while ((m = NEWLINE_RE.exec(str))) {
        if (m.index > i) putText(ds, dir, str.slice(i, m.index), time);
        else if (!liveOpen(ds)) ds.open = newRecord(dir, 'data', time, false); // blank line
        ds.open = null;
        i = NEWLINE_RE.lastIndex;
        if (m[0] === '\r' && i === str.length) ds.cr = true;
      }
      if (i < str.length) putText(ds, dir, str.slice(i), time);
    }

    function feedBytes(dir, bytes, time, format) {
      const ds = dirs[dir];
      const table = format === 'hex' ? HEX : BIN;
      const perLine = format === 'hex' ? HEX_PER_LINE : BIN_PER_LINE;
      let r = liveOpen(ds);
      let buf = '';
      for (let k = 0; k < bytes.length; k++) {
        if (!r) { r = ds.open = newRecord(dir, 'data', time, false); buf = ''; }
        const b = bytes[k];
        buf += (r.bytes || buf ? ' ' : '') + table[b];
        r.bytes++;
        if (b === 0x0a || r.bytes >= perLine) {
          appendTo(r, buf);
          buf = '';
          ds.open = r = null;
        }
      }
      if (r && buf) appendTo(r, buf);
    }

    function data(dir, bytes, time) {
      const format = prefs.rxFormat;
      if (format === 'text') {
        feedText(dir, dirs[dir].dec.decode(bytes, { stream: true }), time);
      } else {
        feedBytes(dir, bytes, time, format);
      }
    }

    /** End every open line and flush decoders (format switch / new session). */
    function closeAll() {
      for (const dir of ['rx', 'tx']) {
        const ds = dirs[dir];
        const tail = ds.dec.decode();
        if (tail && prefs.rxFormat === 'text') putText(ds, dir, tail, Date.now());
        dirs[dir] = newDirState();
      }
    }

    function resetDir(dir) { dirs[dir] = newDirState(); }

    function sys(text, kind = 'sys') {
      const r = newRecord('sys', kind, Date.now(), false);
      r.text = String(text).replace(CTRL_RE, ctrlPicture);
      r.len = r.text.length;
      return r;
    }

    function build(r) {
      const row = document.createElement('div');
      row.className = r.kind === 'data' ? `ln ${r.dir}${r.cont ? ' cont' : ''}` : `ln ${r.kind}`;
      const t = document.createElement('span');
      t.className = 't';
      t.textContent = fmtTime(r.time);
      const c = document.createElement('span');
      c.className = 'c';
      r.node = document.createTextNode(r.text);
      c.appendChild(r.node);
      row.append(t, c);
      r.el = row;
      r.text = '';
      return row;
    }

    function schedule() {
      if (queued) return;
      queued = true;
      requestAnimationFrame(commit);
    }

    function commit() {
      queued = false;
      const log = el.log;
      const stick = prefs.autoScroll && pinned && !selecting;

      for (const r of dirty) {
        if (!r.dead && r.node && r.pend) r.node.appendData(r.pend);
        r.pend = '';
      }
      dirty.clear();

      let added = 0;
      if (fresh.length) {
        const frag = document.createDocumentFragment();
        for (const r of fresh) {
          if (r.dead || r.gen !== gen) continue;
          frag.appendChild(build(r));
          lines.push(r);
          added++;
        }
        fresh = [];
        el.logInner.appendChild(frag);
      }

      trim();
      updateEmpty();

      if (stick) {
        log.scrollTop = log.scrollHeight;
        return;
      }
      if (added) pinned = log.scrollHeight - log.scrollTop - log.clientHeight < 24;
      if (added && !pinned) {
        unseen += added;
        el.jumpLabel.textContent = `最新へ (${unseen.toLocaleString()} 行)`;
        el.jump.hidden = false;
      }
    }

    function trim() {
      const excess = lines.length - prefs.maxLines;
      if (excess <= 0) return;
      const removed = lines.splice(0, excess);
      if (excess > 200) {
        const range = document.createRange();
        range.setStartBefore(removed[0].el);
        range.setEndAfter(removed[removed.length - 1].el);
        range.deleteContents();
      } else {
        for (const r of removed) r.el.remove();
      }
      for (const r of removed) { r.dead = true; r.el = null; r.node = null; dirty.delete(r); }
    }

    function clear() {
      gen++;
      lines = [];
      fresh = [];
      dirty.clear();
      for (const dir of ['rx', 'tx']) { dirs[dir].open = null; }
      el.logInner.textContent = '';
      unseen = 0;
      el.jump.hidden = true;
      pinned = true;
      updateEmpty();
    }

    function count() { return lines.length + fresh.length; }

    function updateEmpty() {
      el.empty.hidden = count() > 0;
    }

    function onScroll() {
      const log = el.log;
      const dist = log.scrollHeight - log.scrollTop - log.clientHeight;
      pinned = dist < 24;
      if (pinned && !el.jump.hidden) { el.jump.hidden = true; unseen = 0; }
    }

    function toBottom() {
      pinned = true;
      unseen = 0;
      el.jump.hidden = true;
      el.log.scrollTop = el.log.scrollHeight;
    }

    function setSelecting(v) {
      selecting = v;
      if (!v && prefs.autoScroll && pinned) schedule();
    }

    function isPinned() { return pinned; }

    return { data, closeAll, resetDir, sys, clear, count, onScroll, toBottom, trim, schedule, setSelecting, isPinned, updateEmpty };
  })();

  // ── Activity LEDs ────────────────────────────────────────
  const ledTimers = { rx: 0, tx: 0 };
  function blink(dir) {
    const led = dir === 'rx' ? el.ledRx : el.ledTx;
    if (!ledTimers[dir]) led.classList.add('on');
    clearTimeout(ledTimers[dir]);
    ledTimers[dir] = setTimeout(() => { led.classList.remove('on'); ledTimers[dir] = 0; }, 70);
  }

  let counterQueued = false;
  function updateCounters() {
    if (counterQueued) return;
    counterQueued = true;
    requestAnimationFrame(() => {
      counterQueued = false;
      el.rxCount.textContent = fmtBytes(S.rxBytes);
      el.txCount.textContent = fmtBytes(S.txBytes);
    });
  }

  function toBytes(b) {
    if (b instanceof Uint8Array) return b;
    if (b instanceof ArrayBuffer) return new Uint8Array(b);
    if (ArrayBuffer.isView(b)) return new Uint8Array(b.buffer, b.byteOffset, b.byteLength);
    if (Array.isArray(b)) return Uint8Array.from(b);
    if (b && typeof b === 'object' && Array.isArray(b.data)) return Uint8Array.from(b.data); // serialized Buffer
    return new Uint8Array(0);
  }

  function onData(ev) {
    const dir = ev.direction === 'tx' ? 'tx' : 'rx';
    const bytes = toBytes(ev.bytes);
    if (!bytes.length) return;
    const time = typeof ev.time === 'number' && Number.isFinite(ev.time) ? ev.time : Date.now();
    if (dir === 'rx') S.rxBytes += bytes.length; else S.txBytes += bytes.length;
    updateCounters();
    blink(dir);
    if (dir === 'tx' && !prefs.echo) return;
    LOG.data(dir, bytes, time);
  }

  // ─────────────────────────────────────────────────────────
  // Connection state
  // ─────────────────────────────────────────────────────────
  function describeTarget(t = S.target) {
    if (!t) return '';
    if (t.mode === 'tcp') return `${t.host}:${t.port}`;
    return `${t.path} · ${t.baudRate} ${t.dataBits}${PARITY_LETTER[t.parity]}${t.stopBits}`;
  }

  function applyState(state, message, { fromEvent = false } = {}) {
    if (!(state in STATE_LABEL)) return;
    const prev = S.conn;
    if (fromEvent) S.stateSeq++;
    S.conn = state;
    el.app.dataset.conn = state;

    if (prev !== state) {
      if (state === 'connected') {
        LOG.closeAll();
        hideAlert();
        LOG.sys(`接続しました — ${describeTarget()}`);
        announce(`接続しました ${describeTarget()}`);
      } else if (state === 'disconnected' && prev !== 'disconnected') {
        LOG.closeAll();
        if (prev === 'connected' || prev === 'reconnecting') LOG.sys('切断しました');
        announce('切断しました');
      } else if (state === 'reconnecting') {
        LOG.sys('接続が切れました。再接続を試みています…');
        announce('再接続を試みています');
      }
    }

    if (message) {
      const text = explain(cleanMessage(message));
      setStatus(text, { sticky: state !== 'connected' });
      const sameAsError = S.lastError.msg === text && Date.now() - S.lastError.at < ERROR_DEDUPE_MS;
      if (!sameAsError && prev !== state && state !== 'connected') LOG.sys(text);
    } else if (prev !== state) {
      setStatus(state === 'connected' ? '' : el.statusText.textContent, { sticky: true });
    }

    render();
  }

  async function doConnect() {
    if (S.busy || S.conn !== 'disconnected') return;
    const opts = buildConnectOptions();
    if (!opts) return;
    S.target = opts;
    S.busy = true;
    hideAlert();
    const seq = S.stateSeq;
    applyState('connecting');
    try {
      await api.connect(opts);
      if (S.stateSeq === seq && S.conn === 'connecting') applyState('connected');
    } catch (e) {
      showError(e);
      // a rejected connect leaves us idle unless the backend moved on (e.g. reconnecting)
      if (S.stateSeq === seq || S.conn === 'connecting') applyState('disconnected');
      if (opts.mode === 'serial') refreshPorts({ quiet: true });
    } finally {
      S.busy = false;
      render();
    }
  }

  async function doDisconnect() {
    if (S.busy && S.conn === 'disconnected') return;
    S.busy = true;
    render();
    const seq = S.stateSeq;
    try {
      await api.disconnect();
      if (S.stateSeq === seq && S.conn !== 'disconnected') applyState('disconnected');
    } catch (e) {
      showError(e);
    } finally {
      S.busy = false;
      render();
    }
  }

  function buildConnectOptions() {
    readFieldsIntoPrefs();
    if (prefs.mode === 'serial') {
      const path = el.port.value;
      if (!path) {
        const msg = S.ports.length
          ? 'ポートを選択してください。'
          : 'シリアルポートが見つかりません。デバイスを接続して一覧を更新するか、TCP を選択してください。';
        flagInvalid(el.port, msg);
        return null;
      }
      const baud = currentBaud();
      if (!baud) {
        showCustomBaud(true);
        flagInvalid(el.baudCustom, 'カスタムボーレートは 1〜20000000 の整数で入力してください (例: 250000)。');
        return null;
      }
      return {
        mode: 'serial',
        path,
        baudRate: baud,
        dataBits: prefs.dataBits,
        stopBits: prefs.stopBits,
        parity: prefs.parity,
        dtr: prefs.dtr,
        rts: prefs.rts,
        autoReconnect: prefs.autoReconnect
      };
    }
    const host = el.host.value.trim();
    if (!host || /\s/.test(host)) {
      flagInvalid(el.host, 'ホスト名または IP アドレスを入力してください。');
      return null;
    }
    const port = parsePort(el.tcpPort.value);
    if (!port) {
      flagInvalid(el.tcpPort, 'ポート番号は 1〜65535 で入力してください。');
      return null;
    }
    return { mode: 'tcp', host, port, autoReconnect: prefs.autoReconnect };
  }

  // ── Baud rate: preset dropdown + "カスタム…" with an inline number box
  function isPresetBaud(n) {
    return [...el.baudSelect.options].some((o) => o.value === String(n));
  }
  function showCustomBaud(show) {
    el.baudCustom.hidden = !show;
    el.baudField.classList.toggle('is-custom', show);
  }
  /** Reflect a numeric baud in the UI; unknown values go to the custom box. */
  function setBaudUI(n) {
    if (isPresetBaud(n)) {
      el.baudSelect.value = String(n);
      el.baudCustom.value = '';
      showCustomBaud(false);
    } else {
      el.baudSelect.value = 'custom';
      el.baudCustom.value = n ? String(n) : '';
      showCustomBaud(true);
    }
    el.baudCustom.removeAttribute('aria-invalid');
  }
  /** Numeric baud currently chosen, or 0 when the custom value is invalid. */
  function currentBaud() {
    if (el.baudSelect.value === 'custom') return parseBaud(el.baudCustom.value);
    return parseBaud(el.baudSelect.value);
  }

  function parseBaud(v) {
    const s = String(v).trim().replace(/[,_\s]/g, '');
    if (!/^\d{1,8}$/.test(s)) return 0;
    const n = Number(s);
    return n >= 1 && n <= 20000000 ? n : 0;
  }
  function parsePort(v) {
    const s = String(v).trim();
    if (!/^\d{1,5}$/.test(s)) return 0;
    const n = Number(s);
    return n >= 1 && n <= 65535 ? n : 0;
  }

  function flagInvalid(input, msg) {
    input.setAttribute('aria-invalid', 'true');
    setStatus(msg, { sticky: true });
    el.alertText.textContent = msg;
    el.alert.hidden = false;
    input.focus();
    const clear = () => {
      input.removeAttribute('aria-invalid');
      input.removeEventListener('input', clear);
      input.removeEventListener('change', clear);
    };
    input.addEventListener('input', clear);
    input.addEventListener('change', clear);
  }

  // ─────────────────────────────────────────────────────────
  // Ports
  // ─────────────────────────────────────────────────────────
  function portLabel(p) {
    let desc = (p.friendlyName || '').replace(/\s*\((COM\d+)\)\s*$/i, '').trim();
    if (!desc || desc.toUpperCase() === p.path.toUpperCase()) desc = (p.manufacturer || '').trim();
    return desc ? `${p.path} — ${desc}` : p.path;
  }

  function comSort(a, b) {
    const na = /^COM(\d+)$/i.exec(a.path);
    const nb = /^COM(\d+)$/i.exec(b.path);
    if (na && nb) return Number(na[1]) - Number(nb[1]);
    return a.path.localeCompare(b.path);
  }

  function renderPorts(list, { force = false } = {}) {
    const ports = list.filter((p) => p && typeof p.path === 'string' && p.path).sort(comSort);
    const sig = JSON.stringify(ports.map((p) => [p.path, portLabel(p)]));
    const prevPaths = new Set(S.ports.map((p) => p.path));
    const hadList = S.portsLoaded;
    S.ports = ports;
    S.portsLoaded = true;

    let want = S.pendingSelect || el.port.value || prefs.path;
    if (!want && ports.length) want = ports[0].path;
    const known = ports.some((p) => p.path === want);

    if (!force && sig === S.portSig && el.port.value === want) {
      updateEmptyState();
      return;
    }
    S.portSig = sig;

    const frag = document.createDocumentFragment();
    if (!ports.length && !want) {
      const o = new Option('ポートが見つかりません', '');
      frag.appendChild(o);
    }
    for (const p of ports) {
      const o = new Option(portLabel(p), p.path);
      o.title = [p.friendlyName, p.manufacturer].filter(Boolean).join(' / ');
      frag.appendChild(o);
    }
    if (want && !known) {
      // keep the user's choice visible even while the device is unplugged
      const o = new Option(`${want} (見つかりません)`, want);
      frag.appendChild(o);
    }
    el.port.textContent = '';
    el.port.appendChild(frag);
    el.port.value = want || '';
    if (want && known && S.pendingSelect === want) S.pendingSelect = null;

    if (hadList) {
      const added = ports.filter((p) => !prevPaths.has(p.path)).map((p) => p.path);
      if (added.length) setStatus(`新しいポート: ${added.join(', ')}`);
    }
    updateTitle();
    updateEmptyState();
  }

  async function refreshPorts({ quiet = false } = {}) {
    if (!api) return;
    if (S.refreshing) return S.refreshing;
    el.refresh.classList.add('spinning');
    el.refresh.setAttribute('aria-busy', 'true');
    S.refreshing = (async () => {
      try {
        const list = await api.listPorts();
        renderPorts(Array.isArray(list) ? list : []);
        if (!quiet) {
          const n = S.ports.length;
          const msg = n ? `${n} 個のポートが見つかりました。` : 'ポートが見つかりません。デバイスを接続するか、TCP を選択してください。';
          setStatus(msg);
          announce(msg);
        }
      } catch (e) {
        if (!quiet) showError(e, { log: false });
      } finally {
        el.refresh.classList.remove('spinning');
        el.refresh.removeAttribute('aria-busy');
        S.refreshing = null;
      }
    })();
    return S.refreshing;
  }

  function pollPorts() {
    if (S.conn !== 'disconnected' || prefs.mode !== 'serial' || document.hidden) return;
    if (document.activeElement === el.port) return; // don't disturb an open dropdown
    refreshPorts({ quiet: true });
  }

  /** Main process asks this window to preselect a port (e.g. toast click). */
  async function onPortSelected(path) {
    if (typeof path !== 'string' || !path) return;
    S.pendingSelect = path;
    if (S.conn === 'disconnected') {
      setMode('serial');
      if (S.refreshing) await S.refreshing; // a stale in-flight list may not include it yet
      await refreshPorts({ quiet: true });
      if (S.pendingSelect === path) {
        // still not listed: show it anyway so the choice survives
        renderPorts(S.ports, { force: true });
      }
      el.port.value = path;
      setPref('path', path);
      S.pendingSelect = null;
      setStatus(`${path} を選択しました。「接続」で開始します。`);
      announce(`${path} を選択しました`);
      updateTitle();
    } else {
      setStatus(`${path} が追加されました。現在の接続を切断すると選択できます。`, { sticky: true });
      S.pendingSelect = null;
    }
  }

  // ─────────────────────────────────────────────────────────
  // Sending
  // ─────────────────────────────────────────────────────────

  /** Validate and normalize TX input to the backend's canonical form. */
  function parseTx(raw, enc) {
    if (raw.length > MAX_TX_CHARS) return { ok: false, msg: `送信内容は ${MAX_TX_CHARS.toLocaleString()} 文字以内にしてください。` };
    if (enc === 'text') return { ok: true, text: raw, bytes: new TextEncoder().encode(raw).length };
    const s = raw.trim();
    if (!s) return { ok: true, text: '', bytes: 0 };
    if (enc === 'hex') {
      const cleaned = s.replace(/0x/gi, ' ').replace(/[\s,;:\-_]+/g, ' ').trim();
      const bad = /[^0-9a-f ]/i.exec(cleaned);
      if (bad) return { ok: false, msg: `HEX に使えない文字「${bad[0]}」があります。0-9 と A-F だけを入力してください。` };
      const tokens = cleaned.split(' ').filter(Boolean);
      const pairs = [];
      for (const tok of tokens) {
        if (tok.length % 2) return { ok: false, msg: `「${tok}」は桁数が奇数です。HEX は 2 桁で 1 バイトです (例: 0D 0A)。` };
        for (let i = 0; i < tok.length; i += 2) pairs.push(tok.slice(i, i + 2).toUpperCase());
      }
      return { ok: true, text: pairs.join(' '), bytes: pairs.length };
    }
    // binary
    const cleaned = s.replace(/0b/gi, ' ').replace(/[\s,;:\-_]+/g, ' ').trim();
    const bad = /[^01 ]/.exec(cleaned);
    if (bad) return { ok: false, msg: `BIN に使えない文字「${bad[0]}」があります。0 と 1 だけを入力してください。` };
    const digits = cleaned.replace(/ /g, '');
    if (digits.length % 8) {
      return { ok: false, msg: `BIN は 8 桁で 1 バイトです (現在 ${digits.length} 桁、あと ${8 - (digits.length % 8)} 桁)。` };
    }
    const groups = digits.match(/.{8}/g) || [];
    return { ok: true, text: groups.join(' '), bytes: groups.length };
  }

  let hintTimer = 0;
  function showHint(msg, kind = 'info', { persist = false } = {}) {
    clearTimeout(hintTimer);
    if (!msg) { el.txHint.hidden = true; el.txHint.textContent = ''; return; }
    el.txHint.textContent = msg;
    el.txHint.className = `tx-hint ${kind}`;
    el.txHint.hidden = false;
    if (!persist) hintTimer = setTimeout(() => { el.txHint.hidden = true; }, 4000);
  }

  function liveValidate() {
    const enc = el.txEncoding.value;
    const raw = el.txInput.value;
    if (enc === 'text' || !raw.trim()) {
      el.txInput.removeAttribute('aria-invalid');
      if (el.txHint.classList.contains('error') || el.txHint.classList.contains('info')) showHint('');
      return;
    }
    const r = parseTx(raw, enc);
    if (r.ok) {
      el.txInput.removeAttribute('aria-invalid');
      showHint(`${r.bytes} バイト: ${r.text.length > 72 ? `${r.text.slice(0, 72)}…` : r.text}`, 'info', { persist: true });
    } else {
      el.txInput.setAttribute('aria-invalid', 'true');
      showHint(r.msg, 'error', { persist: true });
    }
  }

  async function doSend() {
    const raw = el.txInput.value;
    const enc = el.txEncoding.value;
    const lineEnding = el.lineEnding.value;
    const parsed = parseTx(raw, enc);
    if (!parsed.ok) {
      el.txInput.setAttribute('aria-invalid', 'true');
      showHint(parsed.msg, 'error', { persist: true });
      return;
    }
    if (!parsed.text && lineEnding === 'none') {
      showHint('送信するデータを入力してください。', 'info');
      return;
    }
    if (S.conn !== 'connected') {
      showHint(S.conn === 'disconnected' ? '未接続です。先に「接続」してください。' : '接続が完了してから送信してください。', 'error');
      return;
    }
    try {
      await api.send({ text: parsed.text, encoding: enc, lineEnding });
      if (raw) pushHistory(raw, enc);
      el.txInput.value = '';
      el.txInput.removeAttribute('aria-invalid');
      showHint('');
      S.histIdx = -1;
    } catch (e) {
      const msg = explain(cleanMessage(e));
      showHint(msg, 'error');
      if (!isDuplicateError(msg)) LOG.sys(`送信できませんでした: ${msg}`, 'err');
    }
  }

  async function sendControl(code, label) {
    if (S.conn !== 'connected') {
      showHint('未接続です。先に「接続」してください。', 'error');
      return;
    }
    try {
      await api.sendControl(code);
      setStatus(`${label} を送信しました。`);
    } catch (e) {
      showError(e);
    }
  }

  function pushHistory(text, enc) {
    const last = S.history[S.history.length - 1];
    if (!last || last.text !== text || last.enc !== enc) {
      S.history.push({ text, enc });
      if (S.history.length > HISTORY_MAX) S.history.splice(0, S.history.length - HISTORY_MAX);
      saveJSON(HIST_KEY, S.history);
    }
  }

  function historyStep(delta) {
    if (!S.history.length) return false;
    if (S.histIdx === -1) {
      if (delta > 0) return false;
      S.histDraft = el.txInput.value;
      S.histIdx = S.history.length;
    }
    const next = S.histIdx + delta;
    if (next < 0) return true;
    if (next >= S.history.length) {
      S.histIdx = -1;
      el.txInput.value = S.histDraft;
    } else {
      S.histIdx = next;
      const h = S.history[next];
      el.txInput.value = h.text;
      if (el.txEncoding.value !== h.enc) {
        el.txEncoding.value = h.enc;
        setPref('txEncoding', h.enc);
        updatePlaceholder();
      }
    }
    const end = el.txInput.value.length;
    el.txInput.setSelectionRange(end, end);
    liveValidate();
    return true;
  }

  function updatePlaceholder() {
    const enc = el.txEncoding.value;
    el.txInput.placeholder =
      enc === 'hex' ? '例: 48 65 6C 6C 6F  (2 桁 = 1 バイト)'
        : enc === 'binary' ? '例: 01001000 01101001  (8 桁 = 1 バイト)'
          : '送信するテキスト — Enter で送信、↑↓ で履歴';
  }

  // ─────────────────────────────────────────────────────────
  // Logging to file
  // ─────────────────────────────────────────────────────────
  function setLogging(path) {
    const next = typeof path === 'string' && path ? path : null;
    if (next === S.logging) return;
    const prev = S.logging;
    S.logging = next;
    if (next) {
      LOG.sys(`ログ保存を開始しました: ${next}`);
      announce('ログ保存を開始しました');
    } else if (prev) {
      LOG.sys(`ログ保存を停止しました: ${prev}`);
      announce('ログ保存を停止しました');
    }
    render();
  }

  async function toggleLogging() {
    if (S.loggingBusy) return;
    S.loggingBusy = true;
    render();
    try {
      if (S.logging) {
        await api.stopLogging();
        setLogging(null);
      } else {
        const path = await api.startLogging();
        if (path) setLogging(path);
      }
    } catch (e) {
      showError(e);
    } finally {
      S.loggingBusy = false;
      render();
    }
  }

  // ─────────────────────────────────────────────────────────
  // UI wiring
  // ─────────────────────────────────────────────────────────
  function applyTheme() {
    const t = prefs.theme;
    if (t === 'auto') document.documentElement.removeAttribute('data-theme');
    else document.documentElement.dataset.theme = t;
  }

  function setMode(mode) {
    if (mode !== 'serial' && mode !== 'tcp') return;
    setPref('mode', mode);
    for (const r of el.modeRadios) r.checked = r.value === mode;
    render();
    if (mode === 'serial') refreshPorts({ quiet: true });
  }

  function readFieldsIntoPrefs() {
    if (el.port.value) setPref('path', el.port.value);
    const baud = currentBaud();
    if (baud) setPref('baudRate', baud);
    setPref('host', el.host.value.trim());
    const port = parsePort(el.tcpPort.value);
    if (port) setPref('tcpPort', port);
  }

  function setDetailsOpen(open) {
    setPref('detailsOpen', open);
    el.details.hidden = !open;
    el.detailsToggle.setAttribute('aria-expanded', String(open));
  }

  function setToggle(btn, key, value) {
    setPref(key, value);
    btn.setAttribute('aria-pressed', String(value));
    // name stays stable for screen readers (state comes from aria-pressed);
    // the mouse tooltip spells out the current state
    btn.title = `${btn.dataset.label}: ${value ? 'オン' : 'オフ'}`;
  }

  function updateTitle() {
    let name = '';
    if (S.conn !== 'disconnected' && S.target) {
      name = S.target.mode === 'tcp' ? `${S.target.host}:${S.target.port}` : S.target.path;
    } else if (prefs.mode === 'serial') {
      name = el.port.value;
    } else if (el.host.value.trim()) {
      name = `${el.host.value.trim()}:${el.tcpPort.value.trim()}`;
    }
    const mark = S.conn === 'connected' ? '● ' : '';
    document.title = name ? `${mark}${name} — Simple Serial Monitor` : 'Simple Serial Monitor';
  }

  function updateEmptyState() {
    let title;
    let body;
    if (S.conn === 'connected') {
      title = '受信待ち';
      body = `${describeTarget()} に接続しています。データが届くとここに表示されます。`;
    } else if (S.conn === 'connecting') {
      title = '接続中…';
      body = describeTarget();
    } else if (S.conn === 'reconnecting') {
      title = '再接続待ち…';
      body = `${describeTarget()} への再接続を試みています。中止するには「中止」を押してください。`;
    } else if (prefs.mode === 'serial' && S.portsLoaded && !S.ports.length) {
      title = 'シリアルポートが見つかりません';
      body = 'デバイスを USB に接続してポート一覧を更新するか、TCP を選択してください。';
    } else if (prefs.mode === 'serial') {
      title = '未接続';
      body = 'ポートとボーレートを選んで「接続」を押してください。起動時に自動で接続することはありません。';
    } else {
      title = '未接続';
      body = 'ホストとポート番号を入力して「接続」を押してください。';
    }
    el.emptyTitle.textContent = title;
    el.emptyBody.textContent = body;
  }

  function render() {
    const c = S.conn;
    const idle = c === 'disconnected';
    const mode = prefs.mode;
    el.app.dataset.mode = mode;
    el.app.dataset.conn = c;

    el.serialFields.hidden = mode !== 'serial';
    el.tcpFields.hidden = mode !== 'tcp';

    // configuration is locked while a session exists
    for (const r of el.modeRadios) r.disabled = !idle;
    for (const x of [el.port, el.refresh, el.baudSelect, el.baudCustom, el.host, el.tcpPort, el.dataBits, el.parity, el.stopBits, el.dtr, el.rts, el.autoReconnect]) {
      x.disabled = !idle;
    }

    el.detailSummary.textContent = mode === 'serial'
      ? `${frameSummary()}${prefs.autoReconnect ? ' ⟳' : ''}`
      : `自動再接続 ${prefs.autoReconnect ? 'オン' : 'オフ'}`;

    const label = c === 'connected' ? '切断' : c === 'disconnected' ? '接続' : '中止';
    el.connectLabel.textContent = label;
    el.connect.disabled = S.busy && idle;
    el.connect.setAttribute('aria-label', `${label} (${STATE_LABEL[c]})`);
    el.connectIcon.setAttribute('href', c === 'connected' ? '#i-unplug' : c === 'disconnected' ? '#i-plug' : '#i-x');
    el.connect.title = c === 'connected' ? `切断 — ${describeTarget()}`
      : c === 'disconnected' ? '接続' : '接続の試行を中止';

    el.stateText.textContent = STATE_LABEL[c];
    el.targetText.textContent = idle ? '' : describeTarget();

    const live = c === 'connected';
    el.send.disabled = !live;
    el.send.title = live ? '送信 (Enter)' : '送信 — 接続すると使えます';
    for (const b of el.ctrlBtns) b.disabled = !live;

    el.logBtn.setAttribute('aria-pressed', String(!!S.logging));
    el.logBtn.disabled = S.loggingBusy;
    el.logBtnIcon.setAttribute('href', S.logging ? '#i-stop' : '#i-rec');
    el.logBtn.setAttribute('aria-label', S.logging ? 'ログ保存を停止' : 'ログ保存を開始');
    el.logBtn.title = S.logging ? `ログ保存を停止 — 保存先: ${S.logging}` : 'ログ保存を開始 — 受信データをファイルへ保存 (生バイト)';
    el.loggingText.hidden = !S.logging;
    if (S.logging) {
      el.loggingText.textContent = baseName(S.logging);
      el.loggingText.title = `保存中: ${S.logging}`;
    }

    updateTitle();
    updateEmptyState();
  }

  function initControls() {
    applyTheme();

    for (const r of el.modeRadios) r.checked = r.value === prefs.mode;
    setBaudUI(prefs.baudRate);
    el.host.value = prefs.host;
    el.tcpPort.value = String(prefs.tcpPort);
    el.dataBits.value = String(prefs.dataBits);
    el.parity.value = prefs.parity;
    el.stopBits.value = String(prefs.stopBits);
    el.dtr.checked = prefs.dtr;
    el.rts.checked = prefs.rts;
    el.autoReconnect.checked = prefs.autoReconnect;
    for (const r of el.rxRadios) r.checked = r.value === prefs.rxFormat;
    el.txEncoding.value = prefs.txEncoding;
    el.lineEnding.value = prefs.lineEnding;
    el.maxLines.value = String(prefs.maxLines);
    el.theme.value = prefs.theme;
    setToggle(el.togTimestamps, 'timestamps', prefs.timestamps);
    setToggle(el.togAutoScroll, 'autoScroll', prefs.autoScroll);
    setToggle(el.togEcho, 'echo', prefs.echo);
    setToggle(el.togWrap, 'wrap', prefs.wrap);
    el.log.classList.toggle('ts', prefs.timestamps);
    el.log.classList.toggle('wrap', prefs.wrap);
    setDetailsOpen(prefs.detailsOpen);
    updatePlaceholder();

    // placeholder option until the first list arrives
    if (prefs.path) {
      el.port.appendChild(new Option(prefs.path, prefs.path));
      el.port.value = prefs.path;
    } else {
      el.port.appendChild(new Option('ポートを検索中…', ''));
    }

    // connection
    for (const r of el.modeRadios) r.addEventListener('change', () => r.checked && setMode(r.value));
    el.port.addEventListener('change', () => {
      setPref('path', el.port.value);
      S.pendingSelect = null;
      updateTitle();
    });
    el.refresh.addEventListener('click', () => refreshPorts());
    el.baudSelect.addEventListener('change', () => {
      if (el.baudSelect.value === 'custom') {
        // offer the last non-preset value, otherwise an empty box to type into
        el.baudCustom.value = isPresetBaud(prefs.baudRate) ? '' : String(prefs.baudRate);
        showCustomBaud(true);
        el.baudCustom.focus();
        el.baudCustom.select();
        return;
      }
      showCustomBaud(false);
      el.baudCustom.removeAttribute('aria-invalid');
      const b = parseBaud(el.baudSelect.value);
      if (b) setPref('baudRate', b);
    });
    el.baudCustom.addEventListener('input', () => {
      const raw = el.baudCustom.value.trim();
      if (!raw || parseBaud(raw)) el.baudCustom.removeAttribute('aria-invalid');
      else el.baudCustom.setAttribute('aria-invalid', 'true');
    });
    el.baudCustom.addEventListener('change', () => {
      const b = parseBaud(el.baudCustom.value);
      if (!b) return;
      setPref('baudRate', b);
      if (isPresetBaud(b)) setBaudUI(b); // typed a preset: fold back into the dropdown
      else el.baudCustom.value = String(b);
    });
    el.host.addEventListener('change', () => { setPref('host', el.host.value.trim()); updateTitle(); });
    el.tcpPort.addEventListener('change', () => {
      const p = parsePort(el.tcpPort.value);
      if (p) setPref('tcpPort', p);
      updateTitle();
    });
    for (const input of [el.baudCustom, el.host, el.tcpPort]) {
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); doConnect(); }
      });
    }
    el.detailsToggle.addEventListener('click', () => setDetailsOpen(el.details.hidden));
    el.dataBits.addEventListener('change', () => { setPref('dataBits', Number(el.dataBits.value)); render(); });
    el.parity.addEventListener('change', () => { setPref('parity', el.parity.value); render(); });
    el.stopBits.addEventListener('change', () => { setPref('stopBits', Number(el.stopBits.value)); render(); });
    el.dtr.addEventListener('change', () => setPref('dtr', el.dtr.checked));
    el.rts.addEventListener('change', () => setPref('rts', el.rts.checked));
    el.autoReconnect.addEventListener('change', () => { setPref('autoReconnect', el.autoReconnect.checked); render(); });
    el.connect.addEventListener('click', () => {
      if (S.conn === 'disconnected') doConnect(); else doDisconnect();
    });

    // view
    for (const r of el.rxRadios) {
      r.addEventListener('change', () => {
        if (!r.checked || r.value === prefs.rxFormat) return;
        LOG.closeAll();
        setPref('rxFormat', r.value);
        LOG.sys(`表示形式: ${FORMAT_LABEL[r.value]}`);
      });
    }
    el.togTimestamps.addEventListener('click', () => {
      setToggle(el.togTimestamps, 'timestamps', !prefs.timestamps);
      el.log.classList.toggle('ts', prefs.timestamps);
      if (prefs.autoScroll && LOG.isPinned()) LOG.toBottom();
    });
    el.togAutoScroll.addEventListener('click', () => {
      setToggle(el.togAutoScroll, 'autoScroll', !prefs.autoScroll);
      if (prefs.autoScroll) LOG.toBottom();
    });
    el.togEcho.addEventListener('click', () => {
      setToggle(el.togEcho, 'echo', !prefs.echo);
      if (prefs.echo) LOG.resetDir('tx'); // start TX decoding fresh; skipped bytes are gone
    });
    el.togWrap.addEventListener('click', () => {
      setToggle(el.togWrap, 'wrap', !prefs.wrap);
      el.log.classList.toggle('wrap', prefs.wrap);
      if (prefs.autoScroll && LOG.isPinned()) LOG.toBottom();
    });
    el.logBtn.addEventListener('click', toggleLogging);
    el.clear.addEventListener('click', clearAll);
    el.newWindow.addEventListener('click', openNewWindow);
    el.alertClose.addEventListener('click', hideAlert);
    el.jump.addEventListener('click', () => { LOG.toBottom(); el.log.focus({ preventScroll: true }); });

    // log scrolling & selection
    el.log.addEventListener('scroll', LOG.onScroll, { passive: true });
    el.log.addEventListener('pointerdown', (e) => { if (e.button === 0) LOG.setSelecting(true); });
    window.addEventListener('pointerup', () => LOG.setSelecting(false));
    window.addEventListener('blur', () => LOG.setSelecting(false));
    el.log.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'a') {
        e.preventDefault();
        const range = document.createRange();
        range.selectNodeContents(el.logInner);
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(range);
      } else if (e.key === 'End' && !e.ctrlKey) {
        e.preventDefault();
        LOG.toBottom();
      }
    });
    if ('ResizeObserver' in window) {
      new ResizeObserver(() => {
        if (prefs.autoScroll && LOG.isPinned()) el.log.scrollTop = el.log.scrollHeight;
      }).observe(el.log);
    }

    // send
    el.sendForm.addEventListener('submit', (e) => { e.preventDefault(); doSend(); });
    el.txInput.addEventListener('keydown', (e) => {
      if (e.isComposing || e.keyCode === 229) return; // IME conversion in progress
      if (e.key === 'Enter' && !e.shiftKey && !e.altKey) {
        e.preventDefault();
        doSend();
      } else if (e.key === 'ArrowUp' && !e.altKey) {
        if (historyStep(-1)) e.preventDefault();
      } else if (e.key === 'ArrowDown' && !e.altKey) {
        if (historyStep(1)) e.preventDefault();
      } else if (e.key === 'Escape') {
        if (S.histIdx !== -1) {
          S.histIdx = -1;
          el.txInput.value = S.histDraft;
          e.preventDefault();
        }
        showHint('');
      }
    });
    el.txInput.addEventListener('input', () => {
      S.histIdx = -1;
      liveValidate();
    });
    el.txInput.addEventListener('blur', () => {
      if (!el.txHint.classList.contains('error')) showHint('');
    });
    el.txEncoding.addEventListener('change', () => {
      setPref('txEncoding', el.txEncoding.value);
      updatePlaceholder();
      liveValidate();
    });
    el.lineEnding.addEventListener('change', () => setPref('lineEnding', el.lineEnding.value));
    for (const b of el.ctrlBtns) {
      b.addEventListener('click', () => sendControl(Number(b.dataset.code), b.textContent));
    }

    // options popover
    el.maxLines.addEventListener('change', () => {
      setPref('maxLines', Number(el.maxLines.value));
      LOG.trim();
      LOG.updateEmpty();
    });
    el.theme.addEventListener('change', () => { setPref('theme', el.theme.value); applyTheme(); });
    el.clearHistory.addEventListener('click', () => {
      S.history = [];
      S.histIdx = -1;
      saveJSON(HIST_KEY, S.history);
      setStatus('送信履歴を消去しました。');
    });
    setupPopover();

    // global shortcuts
    document.addEventListener('keydown', (e) => {
      if (e.isComposing) return;
      const k = e.key.toLowerCase();
      if (e.ctrlKey && !e.altKey && !e.shiftKey && k === 'l') {
        e.preventDefault();
        clearAll();
      } else if (e.ctrlKey && e.shiftKey && !e.altKey && k === 'n') {
        e.preventDefault();
        openNewWindow();
      }
    });

    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) { pollPorts(); LOG.schedule(); }
    });
  }

  function setupPopover() {
    const pop = el.pop;
    const supported = typeof pop.showPopover === 'function';
    const place = () => {
      const r = el.more.getBoundingClientRect();
      const w = pop.offsetWidth || 280;
      const left = Math.max(8, Math.min(window.innerWidth - w - 8, r.right - w));
      pop.style.left = `${left}px`;
      pop.style.top = `${r.bottom + 6}px`;
    };
    if (supported) {
      pop.addEventListener('toggle', (e) => {
        el.more.setAttribute('aria-expanded', String(e.newState === 'open'));
        if (e.newState === 'open') {
          place();
          el.maxLines.focus();
        }
      });
      pop.addEventListener('beforetoggle', (e) => { if (e.newState === 'open') requestAnimationFrame(place); });
      window.addEventListener('resize', () => { if (pop.matches(':popover-open')) place(); });
    } else {
      // very old runtime: degrade to a toggled panel
      pop.hidden = true;
      el.more.removeAttribute('popovertarget');
      el.more.addEventListener('click', () => {
        pop.hidden = !pop.hidden;
        el.more.setAttribute('aria-expanded', String(!pop.hidden));
        if (!pop.hidden) place();
      });
    }
    el.more.setAttribute('aria-expanded', 'false');
  }

  function clearAll() {
    LOG.clear();
    S.rxBytes = 0;
    S.txBytes = 0;
    updateCounters();
    setStatus('表示をクリアしました。');
  }

  async function openNewWindow() {
    try {
      await api.newWindow();
    } catch (e) {
      showError(e, { log: false });
    }
  }

  // ─────────────────────────────────────────────────────────
  // Boot
  // ─────────────────────────────────────────────────────────
  function onEvent(ev) {
    if (!ev || typeof ev !== 'object') return;
    switch (ev.type) {
      case 'data': onData(ev); break;
      case 'state': applyState(ev.state, ev.message, { fromEvent: true }); break;
      case 'error': showError(ev.message); break;
      case 'logging': setLogging(ev.path); break;
      case 'port-selected': onPortSelected(ev.path); break;
      default: break;
    }
  }

  function boot() {
    initControls();
    render();
    LOG.updateEmpty();

    if (!api) {
      showError('window.monitor が利用できません。アプリから起動してください。', { log: false });
      for (const b of [el.connect, el.refresh, el.logBtn, el.newWindow]) b.disabled = true;
      return;
    }

    try {
      api.onEvent(onEvent);
    } catch (e) {
      showError(e, { log: false });
    }

    refreshPorts({ quiet: true });
    setInterval(pollPorts, PORT_POLL_MS);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot, { once: true });
  else boot();
})();
