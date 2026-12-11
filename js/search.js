/* ==========================================================================
   Everything Hub — global search
   Queries Cinemeta (movies + shows) and the iptv-org channel index in
   parallel, rendering each section as soon as its results arrive.
   ========================================================================== */
(function () {
  'use strict';

  const Hub = window.Hub;
  const { $, el, clear, debounce, showStatus } = Hub;

  const MIN_CHARS = 2;
  const MAX_PER_SECTION = 40;

  let token = 0;
  let lastQuery = '';

  function section(title, gridClass) {
    const count = el('span.count');
    const grid = el('div.' + gridClass, null, el('div.spinner'));
    const node = el('section.result-section', null, el('h2', null, title, count), grid);
    return { node, grid, count };
  }

  async function fill(sec, myToken, load, render, emptyText) {
    try {
      const items = await load();
      if (myToken !== token) return 0;
      clear(sec.grid);
      sec.count.textContent = items.length ? `${items.length}` : '';
      if (!items.length) { showStatus(sec.grid, emptyText); return 0; }
      items.forEach((it) => sec.grid.appendChild(render(it)));
      return items.length;
    } catch (err) {
      if (myToken === token) showStatus(sec.grid, 'Search failed: ' + err.message, true);
      return 0;
    }
  }

  async function runSearch(raw) {
    const q = raw.trim();
    if (q === lastQuery) return;
    lastQuery = q;
    const myToken = ++token;
    const out = clear($('#search-results'));

    if (q.length < MIN_CHARS) {
      if (q.length) showStatus(out, `Type at least ${MIN_CHARS} characters.`);
      return;
    }

    const movies = section('Movies', 'card-grid');
    const shows = section('Shows', 'card-grid');
    const channels = section('Live TV channels', 'channel-grid');
    out.append(movies.node, shows.node, channels.node);

    const { stremio, iptv } = Hub;
    const counts = await Promise.all([
      fill(movies, myToken,
        () => stremio.fetchCatalog('movie', { search: q }).then((r) => r.slice(0, MAX_PER_SECTION)),
        (m) => stremio.posterCard(m, 'movie'), 'No movies found.'),
      fill(shows, myToken,
        () => stremio.fetchCatalog('series', { search: q }).then((r) => r.slice(0, MAX_PER_SECTION)),
        (m) => stremio.posterCard(m, 'series'), 'No shows found.'),
      fill(channels, myToken,
        () => iptv.searchChannels(q, MAX_PER_SECTION),
        iptv.channelCard, 'No channels found.'),
    ]);

    if (myToken === token && counts.every((n) => n === 0)) {
      Hub.toast(`Nothing found for “${q}”.`);
    }
  }

  const input = $('#global-search');
  input.addEventListener('input', debounce(() => runSearch(input.value), 500));
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      runSearch(input.value);
      // Hide the on-screen keyboard and move to the first result.
      setTimeout(() => {
        const first = $('#search-results .card, #search-results .channel');
        if (first) first.focus(); else input.blur();
      }, 600);
    }
  });

  Hub.search = { run: (q) => { input.value = q; Hub.showTab('search'); return runSearch(q); } };
})();
