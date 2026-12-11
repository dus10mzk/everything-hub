/* ==========================================================================
   Everything Hub — core
   Exposes window.Hub: DOM helpers, settings, tabs, modals (with Back-button
   support), the shared video player, toasts and D-pad spatial navigation.
   ========================================================================== */
(function () {
  'use strict';

  const Hub = (window.Hub = window.Hub || {});

  /* ── DOM helpers ───────────────────────────────────────────────────────── */
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

  /**
   * el('div.card#x', {attrs/props/on*}, children...)
   * Children may be strings, nodes, arrays, or null/false (skipped).
   */
  function el(spec, props, ...children) {
    const m = spec.match(/^([a-z0-9-]+)?((?:[.#][\w-]+)*)$/i);
    const node = document.createElement((m && m[1]) || 'div');
    if (m && m[2]) {
      m[2].replace(/([.#])([\w-]+)/g, (_, t, v) => {
        if (t === '.') node.classList.add(v); else node.id = v;
      });
    }
    if (props) {
      for (const [k, v] of Object.entries(props)) {
        if (v == null || v === false) continue;
        if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2), v);
        else if (k === 'dataset') Object.assign(node.dataset, v);
        else if (k === 'style' && typeof v === 'object') Object.assign(node.style, v);
        else if (k in node && k !== 'list') node[k] = v;
        else node.setAttribute(k, v === true ? '' : v);
      }
    }
    appendChildren(node, children);
    return node;
  }
  function appendChildren(node, children) {
    for (const c of children.flat(Infinity)) {
      if (c == null || c === false) continue;
      node.appendChild(c instanceof Node ? c : document.createTextNode(String(c)));
    }
  }

  function clear(node) { while (node.firstChild) node.removeChild(node.firstChild); return node; }

  function debounce(fn, ms) {
    let t;
    return function (...args) { clearTimeout(t); t = setTimeout(() => fn.apply(this, args), ms); };
  }

  /** Make an element act like a button for remote/keyboard users. */
  function activatable(node, handler) {
    if (!node.hasAttribute('tabindex') && !/^(BUTTON|A|INPUT|SELECT|TEXTAREA)$/.test(node.tagName)) {
      node.tabIndex = 0;
    }
    if (!node.getAttribute('role') && node.tagName !== 'BUTTON') node.setAttribute('role', 'button');
    node.addEventListener('click', handler);
    return node;
  }

  /** Fetch helpers with an in-memory cache for GETs. */
  const fetchCache = new Map();
  async function fetchText(url, { cache = true, timeout = 30000 } = {}) {
    if (cache && fetchCache.has(url)) return fetchCache.get(url);
    const p = (async () => {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), timeout);
      try {
        const res = await fetch(url, { signal: ctrl.signal });
        if (!res.ok) throw new Error(`HTTP ${res.status} for ${shortUrl(url)}`);
        return await res.text();
      } catch (err) {
        if (err.name === 'AbortError') throw new Error(`Timed out loading ${shortUrl(url)}`);
        throw err;
      } finally {
        clearTimeout(timer);
      }
    })();
    if (cache) {
      fetchCache.set(url, p);
      p.catch(() => fetchCache.delete(url));
    }
    return p;
  }
  async function fetchJSON(url, opts) { return JSON.parse(await fetchText(url, opts)); }
  function shortUrl(u) { try { const x = new URL(u); return x.host + x.pathname.slice(0, 40); } catch { return u; } }

  /* ── Status / paging helpers used by every grid ────────────────────────── */
  function showStatus(container, msg, isError) {
    clear(container).appendChild(el('div.status' + (isError ? '.error' : ''), null, msg));
  }
  function showSpinner(container) { clear(container).appendChild(el('div.spinner')); }

  /**
   * Render a long list in pages with a "Load more" button (remote-friendly),
   * which also auto-triggers when it scrolls into view.
   */
  function renderPaged(container, items, renderItem, { pageSize = 60, emptyText = 'Nothing found.' } = {}) {
    clear(container);
    if (!items.length) { showStatus(container, emptyText); return; }
    let shown = 0;
    let observer;
    const btn = el('button.load-more', { type: 'button' });
    const more = () => {
      const frag = document.createDocumentFragment();
      const next = items.slice(shown, shown + pageSize);
      next.forEach((it, i) => frag.appendChild(renderItem(it, shown + i)));
      const hadFocus = document.activeElement === btn;
      const firstNew = frag.firstChild;
      container.insertBefore(frag, btn.parentNode ? btn : null);
      shown += next.length;
      if (shown >= items.length) {
        btn.remove();
        if (observer) observer.disconnect();
      } else {
        btn.textContent = `Load more (${items.length - shown} left)`;
        if (!btn.parentNode) container.appendChild(btn);
      }
      if (hadFocus && firstNew) firstNew.focus();
    };
    btn.addEventListener('click', more);
    more();
    if ('IntersectionObserver' in window && btn.parentNode) {
      observer = new IntersectionObserver((entries) => {
        if (entries.some((e) => e.isIntersecting) && btn.parentNode) more();
      }, { rootMargin: '400px' });
      observer.observe(btn);
    }
  }

  /* ── Settings ──────────────────────────────────────────────────────────── */
  const SETTINGS_KEY = 'hub.settings';
  const DEFAULT_SETTINGS = {
    rdKey: '',
    torrentioConfig: '',
    iptvBase: 'https://iptv-org.github.io/iptv/',
  };

  function getSettings() {
    try {
      return { ...DEFAULT_SETTINGS, ...JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}') };
    } catch {
      return { ...DEFAULT_SETTINGS };
    }
  }

  function saveSettings(patch) {
    const next = { ...getSettings(), ...patch };
    if (next.iptvBase && !next.iptvBase.endsWith('/')) next.iptvBase += '/';
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(next));
    document.dispatchEvent(new CustomEvent('hub:settings', { detail: next }));
    return next;
  }

  function fillSettingsForm() {
    const s = getSettings();
    $('#rd-api-key').value = s.rdKey;
    $('#torrentio-hash').value = s.torrentioConfig;
    $('#iptv-base').value = s.iptvBase;
  }

  /* ── Toast ─────────────────────────────────────────────────────────────── */
  let toastTimer;
  function toast(msg, ms = 3500) {
    const t = $('#toast');
    t.textContent = msg;
    t.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.add('hidden'), ms);
  }

  /* ── Tabs & navigation state ───────────────────────────────────────────── */
  const TABS = ['home', 'movies', 'live-tv', 'sports', 'search'];
  const LAST_TAB_KEY = 'hub.lastTab';
  let currentTab = null;

  function showTab(name, { push = true, focus = false } = {}) {
    if (!TABS.includes(name)) name = 'home';
    if (name !== currentTab) {
      $$('.nav-links li').forEach((li) => li.classList.toggle('active', li.dataset.tab === name));
      $$('.tab').forEach((s) => s.classList.toggle('active', s.id === 'tab-' + name));
      const prev = currentTab;
      currentTab = name;
      localStorage.setItem(LAST_TAB_KEY, name);
      if (push && location.hash.slice(1) !== name) history.pushState({ tab: name }, '', '#' + name);
      document.dispatchEvent(new CustomEvent('hub:tab', { detail: { tab: name, prev } }));
      window.scrollTo(0, 0);
    }
    if (focus) focusFirstIn($('#tab-' + name));
  }

  function focusFirstIn(root) {
    const f = focusables(root)[0];
    if (f) f.focus({ preventScroll: false });
  }

  /* ── Modals with hardware Back support ─────────────────────────────────── */
  // Each open modal pushes a history entry, so the TV remote's Back button
  // (which triggers history.back()) closes the top modal instead of leaving.
  const modalStack = [];
  const modalReturnFocus = new Map();
  const modalCloseHandlers = new Map();

  function openModal(id, { onClose } = {}) {
    const m = document.getElementById(id);
    if (!m) return;
    if (modalStack.includes(id)) { focusFirstIn(m); return; }
    modalReturnFocus.set(id, document.activeElement);
    if (onClose) modalCloseHandlers.set(id, onClose);
    m.classList.remove('hidden');
    modalStack.push(id);
    document.body.classList.add('modal-open');
    history.pushState({ modal: id, tab: currentTab }, '', location.href);
    setTimeout(() => focusFirstIn(m), 30);
  }

  function hideModal(id) {
    const i = modalStack.lastIndexOf(id);
    if (i === -1) return;
    modalStack.splice(i, 1);
    const m = document.getElementById(id);
    m.classList.add('hidden');
    const cb = modalCloseHandlers.get(id);
    modalCloseHandlers.delete(id);
    if (cb) cb();
    if (!modalStack.length) document.body.classList.remove('modal-open');
    const back = modalReturnFocus.get(id);
    modalReturnFocus.delete(id);
    if (back && document.contains(back) && back.offsetParent !== null) back.focus();
  }

  function closeModal(id) {
    if (!id) id = modalStack[modalStack.length - 1];
    if (!id) return;
    if (history.state && history.state.modal === id) history.back(); // popstate hides it
    else hideModal(id);
  }

  function topModal() { return modalStack[modalStack.length - 1] || null; }

  window.addEventListener('popstate', (e) => {
    const state = e.state || {};
    // Close every modal that is no longer represented in history.
    while (modalStack.length && state.modal !== topModal()) hideModal(topModal());
    if (!modalStack.length) {
      const tab = location.hash.slice(1) || state.tab || 'home';
      showTab(tab, { push: false });
    }
  });

  /* ── Shared video player (HLS + direct files) ──────────────────────────── */
  let hls = null;

  function openPlayer({ url, title = '', live = false }) {
    if (!url) { toast('No playable URL for this item.'); return; }
    if (location.protocol === 'https:' && url.startsWith('http:')) {
      toast('This stream uses plain HTTP, which the browser may block on an HTTPS site.', 5000);
    }
    const video = $('#video-player');
    $('#player-title').textContent = title;
    setPlayerStatus('Loading…');
    destroyHls();

    // Live IPTV URLs are usually HLS even without a .m3u8 extension.
    const isHls = /\.m3u8(\?|$)/i.test(url) || (live && !/\.(mp4|webm|mkv|mpd|ts)(\?|$)/i.test(url));
    video.dataset.live = live ? '1' : '';

    if (isHls && window.Hls && window.Hls.isSupported()) {
      hls = new window.Hls({ enableWorker: true, lowLatencyMode: live, backBufferLength: 30 });
      hls.on(window.Hls.Events.MANIFEST_PARSED, () => { setPlayerStatus(live ? 'LIVE' : ''); video.play().catch(() => {}); });
      hls.on(window.Hls.Events.ERROR, (_, data) => {
        if (!data.fatal) return;
        if (data.type === window.Hls.ErrorTypes.NETWORK_ERROR && data.details !== 'manifestLoadError') {
          hls.startLoad();
        } else if (data.type === window.Hls.ErrorTypes.MEDIA_ERROR) {
          hls.recoverMediaError();
        } else {
          setPlayerStatus('Stream unavailable');
          toast('Could not load this stream. It may be offline, geo-blocked or blocked by CORS.', 5000);
          destroyHls();
        }
      });
      hls.loadSource(url);
      hls.attachMedia(video);
    } else {
      video.src = url;
      video.play().catch(() => {});
    }

    openModal('player-modal', { onClose: stopPlayer });
    setTimeout(() => video.focus(), 60);
  }

  function setPlayerStatus(text) { $('#player-status').textContent = text; }

  function destroyHls() {
    if (hls) { hls.destroy(); hls = null; }
  }

  function stopPlayer() {
    const video = $('#video-player');
    destroyHls();
    video.pause();
    video.removeAttribute('src');
    video.load();
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  }

  function initPlayerEvents() {
    const video = $('#video-player');
    video.addEventListener('playing', () => setPlayerStatus(video.dataset.live ? 'LIVE' : ''));
    video.addEventListener('waiting', () => setPlayerStatus('Buffering…'));
    video.addEventListener('error', () => {
      if (hls) return; // hls.js reports its own errors
      setPlayerStatus('Playback error');
      toast('This video could not be played (format unsupported or link expired).', 5000);
    });
    $('#player-close').addEventListener('click', () => closeModal('player-modal'));
  }

  /** Remote keys while the player has focus: OK = play/pause, ←/→ = seek. */
  function handlePlayerKeys(e) {
    const video = $('#video-player');
    if (document.activeElement !== video) return false;
    switch (e.key) {
      case 'Enter': case ' ': case 'MediaPlayPause':
        video.paused ? video.play() : video.pause(); return true;
      case 'MediaPlay': video.play(); return true;
      case 'MediaPause': video.pause(); return true;
      case 'ArrowLeft': case 'MediaRewind':
        if (!video.dataset.live && isFinite(video.duration)) { video.currentTime = Math.max(0, video.currentTime - 10); return true; }
        return false;
      case 'ArrowRight': case 'MediaFastForward':
        if (!video.dataset.live && isFinite(video.duration)) { video.currentTime = Math.min(video.duration, video.currentTime + 10); return true; }
        return false;
    }
    return false;
  }

  /* ── D-pad spatial navigation ──────────────────────────────────────────── */
  const FOCUSABLE = 'button, [href], input, select, textarea, video, [tabindex]:not([tabindex="-1"])';

  function focusables(root = document) {
    return $$(FOCUSABLE, root).filter((n) => {
      if (n.disabled) return false;
      const r = n.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && getComputedStyle(n).visibility !== 'hidden';
    });
  }

  function navRoot() {
    const top = topModal();
    return top ? document.getElementById(top) : document;
  }

  function moveFocus(dir) {
    const root = navRoot();
    const items = focusables(root);
    const cur = document.activeElement;
    if (!items.length) return false;
    if (!cur || cur === document.body || !root.contains(cur)) { items[0].focus(); return true; }

    const a = cur.getBoundingClientRect();
    const ax = a.left + a.width / 2, ay = a.top + a.height / 2;
    let best = null, bestScore = Infinity;

    for (const n of items) {
      if (n === cur) continue;
      const b = n.getBoundingClientRect();
      const bx = b.left + b.width / 2, by = b.top + b.height / 2;
      let primary, secondary;
      switch (dir) {
        case 'left':  primary = a.left - b.right;  secondary = Math.abs(ay - by); if (bx >= ax - 1) continue; break;
        case 'right': primary = b.left - a.right;  secondary = Math.abs(ay - by); if (bx <= ax + 1) continue; break;
        case 'up':    primary = a.top - b.bottom;  secondary = Math.abs(ax - bx); if (by >= ay - 1) continue; break;
        case 'down':  primary = b.top - a.bottom;  secondary = Math.abs(ax - bx); if (by <= ay + 1) continue; break;
      }
      // Prefer elements that overlap on the cross axis (same row / column).
      const overlaps = dir === 'left' || dir === 'right'
        ? b.bottom > a.top && b.top < a.bottom
        : b.right > a.left && b.left < a.right;
      const score = Math.max(primary, 0) + secondary * (overlaps ? 0.5 : 3);
      if (score < bestScore) { bestScore = score; best = n; }
    }
    if (best) {
      best.focus({ preventScroll: true });
      best.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' });
      return true;
    }
    return false;
  }

  function isTextInput(n) {
    return n && (n.tagName === 'TEXTAREA' || (n.tagName === 'INPUT' && /^(text|password|search|email|url|number)$/.test(n.type)));
  }

  function onKeyDown(e) {
    const t = document.activeElement;

    if (topModal() === 'player-modal' && handlePlayerKeys(e)) { e.preventDefault(); return; }

    // Back: Escape, BrowserBack, Backspace (outside of text fields)
    if (e.key === 'Escape' || e.key === 'GoBack' || e.key === 'BrowserBack' ||
        (e.key === 'Backspace' && !isTextInput(t))) {
      if (topModal()) { e.preventDefault(); closeModal(); return; }
      if (e.key !== 'Escape' && currentTab !== 'home') { e.preventDefault(); history.back(); return; }
      return;
    }

    const dirs = { ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down' };
    const dir = dirs[e.key];

    if (dir) {
      // Let text fields keep the caret moving until it reaches an edge.
      if (isTextInput(t)) {
        const len = t.value.length;
        if (dir === 'left' && t.selectionStart > 0) return;
        if (dir === 'right' && t.selectionEnd < len) return;
      }
      // Selects handle up/down natively once opened; left/right always navigate.
      if (t && t.tagName === 'SELECT' && (dir === 'up' || dir === 'down') && e.altKey) return;
      if (moveFocus(dir)) e.preventDefault();
      return;
    }

    // OK button on non-native controls
    if ((e.key === 'Enter' || e.key === ' ') && t && t.getAttribute('role') === 'button' && t.tagName !== 'BUTTON') {
      e.preventDefault();
      t.click();
    }
  }

  /* ── Init ──────────────────────────────────────────────────────────────── */
  function init() {
    // Sidebar
    $$('.nav-links li').forEach((li) => activatable(li, () => showTab(li.dataset.tab)));

    // Home tiles
    $$('#tab-home .card[data-goto]').forEach((c) => activatable(c, () => showTab(c.dataset.goto, { focus: true })));

    // Settings
    $('#settings-btn').addEventListener('click', (e) => {
      e.preventDefault();
      fillSettingsForm();
      openModal('settings-modal');
    });
    $('#save-settings').addEventListener('click', () => {
      saveSettings({
        rdKey: $('#rd-api-key').value.trim(),
        torrentioConfig: $('#torrentio-hash').value.trim(),
        iptvBase: $('#iptv-base').value.trim() || DEFAULT_SETTINGS.iptvBase,
      });
      closeModal('settings-modal');
      toast('Settings saved.');
    });

    // Generic close buttons + click on backdrop
    $$('.modal').forEach((m) => {
      $$('.modal-close', m).forEach((b) => b.addEventListener('click', () => closeModal(m.id)));
      m.addEventListener('click', (e) => { if (e.target === m && m.id !== 'player-modal') closeModal(m.id); });
    });

    initPlayerEvents();
    document.addEventListener('keydown', onKeyDown);

    // Initial tab: URL hash wins, then last used tab.
    const start = location.hash.slice(1) || localStorage.getItem(LAST_TAB_KEY) || 'home';
    history.replaceState({ tab: start }, '', '#' + start);
    showTab(start, { push: false });
    setTimeout(() => {
      const active = $('.nav-links li.active');
      if (active) active.focus();
    }, 50);
  }

  Object.assign(Hub, {
    $, $$, el, clear, debounce, activatable, fetchText, fetchJSON,
    showStatus, showSpinner, renderPaged,
    getSettings, saveSettings, toast,
    showTab, get currentTab() { return currentTab; },
    openModal, closeModal, topModal,
    openPlayer, stopPlayer, setPlayerStatus,
    focusFirstIn, moveFocus,
  });

  // Scripts are at the end of <body>, but wait for the rest to register their
  // listeners before firing the first hub:tab event.
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else setTimeout(init, 0);
})();
