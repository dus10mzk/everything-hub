/* ==========================================================================
   Everything Hub — Live TV & Sports (IPTV)
   Parses M3U playlists from iptv-org (or any compatible base URL set in
   Settings) and plays channels in the shared player via hls.js.
   ========================================================================== */
(function () {
  'use strict';

  const Hub = window.Hub;
  const { $, el, clear, debounce, activatable, fetchText, showStatus, showSpinner, renderPaged } = Hub;

  const SPORTS_PLAYLIST = 'categories/sports.m3u';
  const SEARCH_PLAYLIST = 'index.m3u';

  /* ── M3U parser ────────────────────────────────────────────────────────── */
  const ATTR_RE = /([\w-]+)="([^"]*)"/g;

  /**
   * Parse an extended M3U playlist.
   * #EXTINF:-1 tvg-id="x" tvg-logo="y" group-title="News",Channel Name (720p) [Geo-blocked]
   * #EXTVLCOPT:http-referrer=...   (ignored: browsers can't set these headers)
   * https://example.com/stream.m3u8
   */
  function parseM3U(text) {
    const lines = text.split(/\r?\n/);
    const channels = [];
    let cur = null;

    for (let raw of lines) {
      const line = raw.trim();
      if (!line) continue;

      if (line.startsWith('#EXTINF')) {
        const comma = findTitleComma(line);
        const head = comma === -1 ? line : line.slice(0, comma);
        const title = comma === -1 ? '' : line.slice(comma + 1).trim();
        const attrs = {};
        let m;
        ATTR_RE.lastIndex = 0;
        while ((m = ATTR_RE.exec(head))) attrs[m[1].toLowerCase()] = m[2];
        cur = { ...splitTitle(title || attrs['tvg-name'] || 'Unknown'), attrs };
        continue;
      }
      if (line.startsWith('#EXTGRP:') && cur) { cur.attrs['group-title'] = line.slice(8).trim(); continue; }
      if (line.startsWith('#')) continue;

      // A URL line
      if (cur) {
        const a = cur.attrs;
        const groups = (a['group-title'] || 'Undefined').split(';').map((g) => g.trim()).filter(Boolean);
        channels.push({
          id: a['tvg-id'] || '',
          name: cur.name,
          quality: cur.quality,
          tags: cur.tags,
          logo: a['tvg-logo'] || '',
          groups,
          group: groups.join(', '),
          url: line,
          insecure: line.startsWith('http:'),
          search: (cur.name + ' ' + groups.join(' ') + ' ' + (a['tvg-id'] || '')).toLowerCase(),
        });
        cur = null;
      }
    }
    return channels;
  }

  /** The title starts after the first comma that isn't inside a quoted attribute. */
  function findTitleComma(line) {
    let inQuote = false;
    for (let i = 0; i < line.length; i++) {
      const c = line[i];
      if (c === '"') inQuote = !inQuote;
      else if (c === ',' && !inQuote) return i;
    }
    return -1;
  }

  /** "CNN (720p) [Geo-blocked]" → { name: "CNN", quality: "720p", tags: ["Geo-blocked"] } */
  function splitTitle(title) {
    const tags = [];
    let quality = '';
    let name = title.replace(/\[([^\]]+)\]/g, (_, t) => { tags.push(t.trim()); return ''; });
    name = name.replace(/\((\d{3,4}[pi])\)/i, (_, q) => { quality = q; return ''; });
    return { name: name.replace(/\s+/g, ' ').trim() || title, quality, tags };
  }

  /* ── Loading (with parsed-result cache) ────────────────────────────────── */
  const parsed = new Map();

  function playlistUrl(path) {
    if (/^https?:\/\//i.test(path)) return path;
    return Hub.getSettings().iptvBase + path.replace(/^\//, '');
  }

  function loadPlaylist(path) {
    const url = playlistUrl(path);
    if (!parsed.has(url)) {
      // Raw text isn't kept: only the parsed result is cached.
      const p = fetchText(url, { cache: false, timeout: 60000 }).then(parseM3U);
      parsed.set(url, p);
      p.catch(() => parsed.delete(url));
    }
    return parsed.get(url);
  }

  /* ── Channel card ──────────────────────────────────────────────────────── */
  function channelCard(ch) {
    const initials = ch.name.replace(/[^\p{L}\p{N} ]/gu, '').split(' ').filter(Boolean)
      .slice(0, 2).map((w) => w[0]).join('').toUpperCase() || '?';
    const fallback = () => el('div.logo-fallback', null, initials);

    const card = el('div.channel', { title: ch.name },
      el('div.logo-box', null,
        ch.logo
          ? el('img', { src: ch.logo, alt: '', loading: 'lazy', referrerPolicy: 'no-referrer',
              onerror() { this.replaceWith(fallback()); } })
          : fallback()),
      el('div.name', null, ch.name),
      el('div.group', null,
        ch.group,
        ch.quality ? [' ', el('span.badge', null, ch.quality)] : null,
        ch.tags.map((t) => [' ', el('span.badge.warn', null, t)]),
        ch.insecure ? [' ', el('span.badge.warn', { title: 'Plain HTTP stream: may be blocked on HTTPS sites' }, 'HTTP')] : null));

    return activatable(card, () => Hub.openPlayer({ url: ch.url, title: ch.name, live: true }));
  }

  /* ── Live TV tab ───────────────────────────────────────────────────────── */
  const live = { channels: [], token: 0, initialized: false };

  async function loadLiveTV() {
    const list = $('#channel-list');
    const groupSel = $('#group-filter');
    const token = ++live.token;
    showSpinner(list);
    clear(groupSel).appendChild(el('option', { value: '' }, 'All Groups'));

    try {
      const channels = await loadPlaylist($('#playlist-select').value);
      if (token !== live.token) return;
      live.channels = channels;

      const counts = new Map();
      channels.forEach((c) => c.groups.forEach((g) => counts.set(g, (counts.get(g) || 0) + 1)));
      [...counts.keys()].sort((a, b) => a.localeCompare(b)).forEach((g) => {
        groupSel.appendChild(el('option', { value: g }, `${g} (${counts.get(g)})`));
      });
      renderLiveTV();
    } catch (err) {
      if (token === live.token) showStatus(list, 'Could not load playlist: ' + err.message, true);
    }
  }

  function renderLiveTV() {
    const q = $('#channel-filter').value.trim().toLowerCase();
    const group = $('#group-filter').value;
    const items = live.channels.filter((c) =>
      (!group || c.groups.includes(group)) && (!q || c.search.includes(q)));
    renderPaged($('#channel-list'), items, channelCard, {
      pageSize: 60,
      emptyText: live.channels.length ? 'No channels match your filter.' : 'This playlist is empty.',
    });
  }

  /* ── Sports tab ────────────────────────────────────────────────────────── */
  const sports = { channels: [], token: 0, initialized: false };

  async function loadSports() {
    const list = $('#sports-list');
    const token = ++sports.token;
    showSpinner(list);
    try {
      const channels = await loadPlaylist(SPORTS_PLAYLIST);
      if (token !== sports.token) return;
      sports.channels = channels;
      renderSports();
    } catch (err) {
      if (token === sports.token) showStatus(list, 'Could not load sports channels: ' + err.message, true);
    }
  }

  function renderSports() {
    const q = $('#sports-filter').value.trim().toLowerCase();
    const items = sports.channels.filter((c) => !q || c.search.includes(q));
    renderPaged($('#sports-list'), items, channelCard, { pageSize: 60, emptyText: 'No sports channels match.' });
  }

  /* ── Search API (used by search.js) ────────────────────────────────────── */
  async function searchChannels(query, limit = 60) {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    const all = await loadPlaylist(SEARCH_PLAYLIST);
    const starts = [], contains = [];
    for (const c of all) {
      const n = c.name.toLowerCase();
      if (n.startsWith(q)) starts.push(c);
      else if (c.search.includes(q)) contains.push(c);
      if (starts.length >= limit) break;
    }
    return starts.concat(contains).slice(0, limit);
  }

  /* ── Wiring ────────────────────────────────────────────────────────────── */
  $('#playlist-select').addEventListener('change', loadLiveTV);
  $('#group-filter').addEventListener('change', renderLiveTV);
  $('#channel-filter').addEventListener('input', debounce(renderLiveTV, 250));
  $('#sports-filter').addEventListener('input', debounce(renderSports, 250));

  document.addEventListener('hub:tab', (e) => {
    if (e.detail.tab === 'live-tv' && !live.initialized) { live.initialized = true; loadLiveTV(); }
    if (e.detail.tab === 'sports' && !sports.initialized) { sports.initialized = true; loadSports(); }
  });

  // IPTV base URL changed: drop cached playlists and reload what's been opened.
  let lastBase = Hub.getSettings().iptvBase;
  document.addEventListener('hub:settings', (e) => {
    if (e.detail.iptvBase === lastBase) return;
    lastBase = e.detail.iptvBase;
    parsed.clear();
    if (live.initialized) loadLiveTV();
    if (sports.initialized) loadSports();
  });

  Hub.iptv = { parseM3U, loadPlaylist, channelCard, searchChannels };
})();
