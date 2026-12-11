/* ==========================================================================
   Everything Hub — Movies & Shows
   Catalogs + metadata from Cinemeta (Stremio's official addon), streams from
   Torrentio. With a Real-Debrid key, Torrentio returns direct HTTPS links the
   browser can play; without one it only returns torrent hashes.
   ========================================================================== */
(function () {
  'use strict';

  const Hub = window.Hub;
  const { $, el, clear, debounce, activatable, fetchJSON, showStatus, toast } = Hub;

  const CINEMETA = 'https://v3-cinemeta.strem.io';
  const TORRENTIO = 'https://torrentio.strem.fun';

  const GENRES = {
    action: 'Action', comedy: 'Comedy', drama: 'Drama',
    horror: 'Horror', scifi: 'Sci-Fi', thriller: 'Thriller',
  };

  /* ── Cinemeta ──────────────────────────────────────────────────────────── */
  function catalogUrl(type, { search = '', genre = '', skip = 0 } = {}) {
    const extra = [];
    if (search) extra.push('search=' + encodeURIComponent(search));
    else if (genre) extra.push('genre=' + encodeURIComponent(genre));
    if (skip) extra.push('skip=' + skip);
    return `${CINEMETA}/catalog/${type}/top${extra.length ? '/' + extra.join('&') : ''}.json`;
  }

  async function fetchCatalog(type, opts) {
    const data = await fetchJSON(catalogUrl(type, opts));
    return (data.metas || []).filter((m) => m && m.id && m.name);
  }

  async function fetchMeta(type, id) {
    const data = await fetchJSON(`${CINEMETA}/meta/${type}/${encodeURIComponent(id)}.json`);
    if (!data.meta) throw new Error('No details found for this title.');
    return data.meta;
  }

  /* ── Torrentio ─────────────────────────────────────────────────────────── */
  /**
   * Accepts any of:
   *   sort=qualitysize|qualityfilter=480p,scr,cam
   *   https://torrentio.strem.fun/<config>/manifest.json
   *   stremio://torrentio.strem.fun/<config>/manifest.json
   * and appends the Real-Debrid key from Settings when the config lacks one.
   */
  function torrentioBase() {
    const { rdKey, torrentioConfig } = Hub.getSettings();
    let origin = TORRENTIO;
    let cfg = (torrentioConfig || '').trim().replace(/^stremio:\/\//i, 'https://');
    if (/^https?:\/\//i.test(cfg)) {
      try {
        const u = new URL(cfg);
        origin = u.origin;
        cfg = u.pathname;
      } catch { cfg = ''; }
    }
    cfg = cfg.replace(/\/?manifest\.json$/i, '').replace(/^\/+|\/+$/g, '');
    if (rdKey && !/realdebrid=/i.test(cfg)) cfg = cfg ? `${cfg}|realdebrid=${rdKey}` : `realdebrid=${rdKey}`;
    return origin + (cfg ? '/' + cfg : '');
  }

  function hasDebrid() {
    const { rdKey, torrentioConfig } = Hub.getSettings();
    return !!rdKey || /realdebrid=/i.test(torrentioConfig || '');
  }

  async function fetchStreams(type, videoId) {
    // Streams change often and contain per-user links: don't cache.
    const data = await fetchJSON(`${torrentioBase()}/stream/${type}/${videoId}.json`, { cache: false });
    const streams = (data.streams || []).map(parseStream);
    // Cached on Real-Debrid first, otherwise keep Torrentio's ordering.
    return streams.sort((a, b) => (b.cached - a.cached));
  }

  function parseStream(s) {
    const name = s.name || '';
    const title = s.title || s.description || '';
    const text = (name + ' ' + title).toLowerCase();
    let quality = '';
    if (/2160p|4k|uhd/.test(text)) quality = '4K';
    else if (/1080p/.test(text)) quality = '1080p';
    else if (/720p/.test(text)) quality = '720p';
    else if (/480p|sd\b/.test(text)) quality = 'SD';
    return {
      raw: s,
      url: s.url || '',
      name: name.replace(/^Torrentio\s*/i, '').trim() || 'Stream',
      title,
      quality,
      cached: /\[RD\+\]/i.test(name),
      uncachedDebrid: /\[RD download\]/i.test(name),
    };
  }

  /* ── Shared card renderer (also used by search.js) ─────────────────────── */
  function posterCard(meta, type) {
    const t = meta.type || type;
    const year = meta.releaseInfo || meta.year || '';
    const card = el('div.card.poster', { title: meta.name },
      el('div.poster-img', null,
        meta.poster
          ? el('img', { src: meta.poster, alt: '', loading: 'lazy', onerror() { this.replaceWith(meta.name); } })
          : meta.name),
      el('div.meta', null,
        el('h3', null, meta.name),
        el('p', null,
          [year, t === 'series' ? 'Show' : 'Movie'].filter(Boolean).join(' · '),
          meta.imdbRating ? ['  ', el('span.badge', null, '★ ' + meta.imdbRating)] : null)));
    return activatable(card, () => openDetail(t, meta.id));
  }

  /* ── Movies tab: browsing state ────────────────────────────────────────── */
  const state = { type: 'movie', search: '', genre: '', items: [], loading: false, done: false, token: 0 };
  let loadMoreBtn;

  async function loadPage(reset) {
    const grid = $('#movie-results');
    if (reset) {
      state.items = [];
      state.done = false;
      state.token++;
      clear(grid).appendChild(el('div.spinner'));
    }
    if (state.loading && !reset) return;
    const token = state.token;
    state.loading = true;
    // Don't disable the button: that would drop remote focus.
    if (loadMoreBtn) loadMoreBtn.textContent = 'Loading…';

    try {
      const page = await fetchCatalog(state.type, {
        search: state.search,
        genre: state.search ? '' : GENRES[state.genre] || '',
        skip: state.items.length,
      });
      if (token !== state.token) return; // a newer request replaced this one

      // Search ignores the genre server-side; apply it locally when possible.
      const g = GENRES[state.genre];
      const filtered = state.search && g ? page.filter((m) => !m.genres || m.genres.includes(g)) : page;
      const seen = new Set(state.items.map((m) => m.id));
      const fresh = filtered.filter((m) => !seen.has(m.id));
      state.items.push(...fresh);
      // Cinemeta search returns a single page.
      state.done = !!state.search || page.length === 0;

      const focusTarget = !!loadMoreBtn && document.activeElement === loadMoreBtn;
      if (reset) clear(grid);
      if (loadMoreBtn) loadMoreBtn.remove();
      let first = null;
      for (const m of fresh) {
        const c = posterCard(m, state.type);
        if (!first) first = c;
        grid.appendChild(c);
      }
      if (!state.items.length) {
        showStatus(grid, state.search ? `No results for “${state.search}”.` : 'Nothing found.');
      } else if (!state.done) {
        loadMoreBtn = el('button.load-more', { type: 'button', onclick: () => loadPage(false) }, 'Load more');
        grid.appendChild(loadMoreBtn);
      }
      if (focusTarget && first) first.focus();
    } catch (err) {
      if (token !== state.token) return;
      if (reset) showStatus(grid, 'Could not load catalog: ' + err.message, true);
      else toast('Could not load more: ' + err.message);
      if (loadMoreBtn) loadMoreBtn.textContent = 'Load more';
    } finally {
      if (token === state.token) state.loading = false;
    }
  }

  /* ── Detail modal ──────────────────────────────────────────────────────── */
  let detailToken = 0;

  async function openDetail(type, id) {
    const body = $('#detail-body');
    const token = ++detailToken;
    clear(body).appendChild(el('div.spinner'));
    Hub.openModal('detail-modal');

    let meta;
    try {
      meta = await fetchMeta(type, id);
    } catch (err) {
      if (token === detailToken) showStatus(body, 'Could not load details: ' + err.message, true);
      return;
    }
    if (token !== detailToken) return;
    renderDetail(meta, type, token);
  }

  function renderDetail(meta, type, token) {
    const body = clear($('#detail-body'));
    const facts = [
      meta.releaseInfo || meta.year,
      meta.runtime,
      meta.imdbRating ? '★ ' + meta.imdbRating : null,
      (meta.genres || meta.genre || []).slice(0, 4).join(', '),
    ].filter(Boolean);

    const hero = el('div.detail-hero', { style: meta.background ? { backgroundImage: `url("${meta.background}")` } : null },
      meta.poster ? el('img.detail-poster', { src: meta.poster, alt: '' }) : null,
      el('div.detail-info', null,
        el('h2', null, meta.name),
        el('div.detail-facts', null, facts.map((f) => el('span', null, f))),
        meta.description ? el('p.detail-desc', null, meta.description) : null));

    const streamsList = el('div.scroll-list#stream-list');
    const streamsHeading = el('h3', null, 'Streams');
    const streamsCol = el('div.detail-col.streams', null, streamsHeading, streamsList);
    const lower = el('div.detail-lower');

    body.append(hero, lower);

    if (type === 'series') {
      const videos = (meta.videos || []).filter((v) => v.season != null && v.episode != null);
      const seasons = [...new Set(videos.map((v) => v.season))].sort((a, b) => (a || 999) - (b || 999));
      const epList = el('div.scroll-list');
      const seasonSelect = el('select', { 'aria-label': 'Season' },
        seasons.map((s) => el('option', { value: s }, s === 0 ? 'Specials' : 'Season ' + s)));

      const renderEpisodes = () => {
        const season = Number(seasonSelect.value);
        clear(epList);
        videos
          .filter((v) => v.season === season)
          .sort((a, b) => a.episode - b.episode)
          .forEach((v) => {
            const label = v.name || v.title || 'Episode ' + v.episode;
            const aired = v.released ? new Date(v.released) : null;
            const future = aired && aired > new Date();
            const btn = el('button.episode', { type: 'button' },
              el('span.ep-num', null, 'E' + v.episode),
              label,
              future ? ['  ', el('span.badge', null, 'Upcoming')] : null);
            btn.addEventListener('click', () => {
              epList.querySelectorAll('.episode.active').forEach((b) => b.classList.remove('active'));
              btn.classList.add('active');
              const vid = v.id || `${meta.id}:${v.season}:${v.episode}`;
              const epTitle = `${meta.name} — S${pad(v.season)}E${pad(v.episode)} ${label}`;
              loadStreams('series', vid, epTitle, streamsList, streamsHeading, token);
            });
            epList.appendChild(btn);
          });
        if (!epList.firstChild) showStatus(epList, 'No episodes listed.');
      };
      seasonSelect.addEventListener('change', renderEpisodes);
      if (seasons.length) seasonSelect.value = String(seasons.find((s) => s > 0) ?? seasons[0]);
      renderEpisodes();

      lower.append(
        el('div.detail-col.episodes', null, el('h3', null, 'Episodes ', seasons.length ? seasonSelect : null), epList),
        streamsCol);
      showStatus(streamsList, 'Pick an episode to see streams.');
      setTimeout(() => { const f = epList.querySelector('.episode'); if (f) f.focus(); }, 60);
    } else {
      lower.append(streamsCol);
      loadStreams('movie', meta.id, meta.name, streamsList, streamsHeading, token, true);
    }
  }

  async function loadStreams(type, videoId, title, list, heading, token, focusFirst) {
    clear(list).appendChild(el('div.spinner'));
    heading.textContent = 'Streams';
    let streams;
    try {
      streams = await fetchStreams(type, videoId);
    } catch (err) {
      if (token === detailToken) showStatus(list, 'Could not load streams from Torrentio: ' + err.message, true);
      return;
    }
    if (token !== detailToken) return;

    clear(list);
    const debrid = hasDebrid();
    heading.append(' ', el('span.badge', null, String(streams.length)),
      debrid ? ' ' : null, debrid ? el('span.badge.ok', null, 'Real-Debrid') : null);

    if (!debrid) {
      list.appendChild(el('div.status.error', null,
        'Add a Real-Debrid API key in Settings to play these. Browsers cannot play torrents directly.'));
    }
    if (!streams.length) {
      list.appendChild(el('div.status', null, 'No streams found for this title.'));
      return;
    }

    let first = null;
    for (const s of streams) {
      const playable = !!s.url;
      const btn = el('button.stream' + (playable ? '' : '.disabled'), { type: 'button' },
        el('div.stream-top', null,
          s.quality ? el('span.badge.accent', null, s.quality) : null,
          s.cached ? el('span.badge.ok', null, 'Cached') : null,
          s.uncachedDebrid ? el('span.badge.warn', null, 'Not cached') : null,
          el('span.stream-name', null, s.name.replace(/\n/g, ' '))),
        el('div.stream-title', null, s.title));
      btn.addEventListener('click', () => {
        if (!playable) { toast('This stream needs Real-Debrid. Add your API key in Settings.'); return; }
        if (s.uncachedDebrid) toast('Not cached on Real-Debrid yet. It may take a while to start.', 5000);
        Hub.openPlayer({ url: s.url, title });
      });
      if (!first) first = btn;
      list.appendChild(btn);
    }
    if (focusFirst && first && Hub.topModal() === 'detail-modal') first.focus();
  }

  function pad(n) { return String(n).padStart(2, '0'); }

  /* ── Wiring ────────────────────────────────────────────────────────────── */
  let initialized = false;

  function initTab() {
    if (initialized) return;
    initialized = true;
    loadPage(true);
  }

  document.querySelectorAll('#type-pills .pill').forEach((p) => {
    p.addEventListener('click', () => {
      if (state.type === p.dataset.type) return;
      document.querySelectorAll('#type-pills .pill').forEach((x) => x.classList.toggle('active', x === p));
      state.type = p.dataset.type;
      loadPage(true);
    });
  });

  $('#movies-search').addEventListener('input', debounce((e) => {
    const q = e.target.value.trim();
    if (q === state.search) return;
    state.search = q;
    loadPage(true);
  }, 450));

  $('#genre-filter').addEventListener('change', (e) => {
    state.genre = e.target.value;
    loadPage(true);
  });

  document.addEventListener('hub:tab', (e) => { if (e.detail.tab === 'movies') initTab(); });

  // Close the detail view's stale requests when it's dismissed.
  const detailModal = $('#detail-modal');
  new MutationObserver(() => {
    if (detailModal.classList.contains('hidden')) detailToken++;
  }).observe(detailModal, { attributes: true, attributeFilter: ['class'] });

  Hub.stremio = { fetchCatalog, fetchMeta, fetchStreams, posterCard, openDetail, hasDebrid, torrentioBase };
})();
