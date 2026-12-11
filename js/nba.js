/* ==========================================================================
   Everything Hub — NBA scoreboard (Sports tab)
   Today's games from ESPN's public scoreboard feed (it allows browser
   requests; cdn.nba.com does not). Live games auto-refresh. Picking a game
   shows its TV networks and any matching channels from the Sports playlist.
   ========================================================================== */
(function () {
  'use strict';

  const Hub = window.Hub;
  const { $, el, clear, activatable, fetchJSON, showStatus, showSpinner } = Hub;

  const FEED = 'https://site.api.espn.com/apis/site/v2/sports/basketball/nba/scoreboard';
  const SPORTS_PLAYLIST = 'categories/sports.m3u';
  const LIVE_REFRESH_MS = 30000;
  const IDLE_REFRESH_MS = 5 * 60000;

  const state = {
    offset: 0,          // days from today: -1, 0, 1
    games: [],
    token: 0,
    timer: null,
    openGameId: null,
    initialized: false,
  };

  /* ── Dates ─────────────────────────────────────────────────────────────── */
  function dayFromToday(offset) {
    const d = new Date();
    d.setHours(12, 0, 0, 0);
    d.setDate(d.getDate() + offset);
    return d;
  }
  function ymd(d) {
    return d.getFullYear() + String(d.getMonth() + 1).padStart(2, '0') + String(d.getDate()).padStart(2, '0');
  }
  function timeOf(iso) {
    return new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  }
  function dayLabel(offset) {
    if (offset === 0) return 'Today';
    if (offset === -1) return 'Yesterday';
    if (offset === 1) return 'Tomorrow';
    return dayFromToday(offset).toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' });
  }

  /* ── Feed → simple game objects ────────────────────────────────────────── */
  function toGame(ev) {
    const comp = (ev.competitions && ev.competitions[0]) || {};
    const type = (ev.status && ev.status.type) || {};
    const team = (side) => {
      const c = (comp.competitors || []).find((x) => x.homeAway === side) || {};
      const t = c.team || {};
      return {
        abbr: t.abbreviation || '?',
        name: t.shortDisplayName || t.displayName || '?',
        full: t.displayName || '',
        logo: t.logo || '',
        color: t.color ? '#' + t.color : '',
        record: (c.records && c.records[0] && c.records[0].summary) || '',
        score: c.score != null && c.score !== '' ? Number(c.score) : null,
        winner: !!c.winner,
      };
    };
    const national = [], local = [];
    (comp.broadcasts || []).forEach((b) => {
      (b.names || []).forEach((n) => (b.market === 'national' ? national : local).push(n));
    });
    return {
      id: ev.id,
      date: ev.date,
      state: type.state || 'pre',            // pre | in | post
      detail: type.shortDetail || type.detail || '',
      away: team('away'),
      home: team('home'),
      venue: (comp.venue && comp.venue.fullName) || '',
      national,
      local,
    };
  }

  /* ── Loading ───────────────────────────────────────────────────────────── */
  async function load({ quiet = false } = {}) {
    const grid = $('#nba-games');
    const token = ++state.token;
    if (!quiet) showSpinner(grid);
    try {
      const url = FEED + '?dates=' + ymd(dayFromToday(state.offset)) + '&_=' + Date.now();
      const data = await fetchJSON(url, { cache: false, timeout: 20000 });
      if (token !== state.token) return;
      state.games = (data.events || []).map(toGame).sort(sortGames);
      render();
      $('#nba-updated').textContent = 'Updated ' + new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
      if (state.openGameId) refreshOpenModal();
    } catch (err) {
      if (token !== state.token) return;
      if (!quiet || !state.games.length) showStatus(grid, 'Could not load NBA games: ' + err.message, true);
    } finally {
      if (token === state.token) schedule();
    }
  }

  /** Live games first, then upcoming by start time, then finals. */
  function sortGames(a, b) {
    const rank = { in: 0, pre: 1, post: 2 };
    return (rank[a.state] - rank[b.state]) || (new Date(a.date) - new Date(b.date));
  }

  function schedule() {
    clearTimeout(state.timer);
    if (Hub.currentTab !== 'sports' || document.hidden) return;
    const anyLive = state.games.some((g) => g.state === 'in');
    const ms = anyLive ? LIVE_REFRESH_MS : state.offset === 0 ? IDLE_REFRESH_MS : 0;
    if (ms) state.timer = setTimeout(() => load({ quiet: true }), ms);
  }

  /* ── Rendering ─────────────────────────────────────────────────────────── */
  function render() {
    const grid = clear($('#nba-games'));
    const live = state.games.filter((g) => g.state === 'in').length;
    $('#nba-live-count').textContent = live ? `${live} live` : '';
    $('#nba-live-count').classList.toggle('hidden', !live);
    if (!state.games.length) {
      showStatus(grid, `No NBA games ${state.offset === 0 ? 'today' : dayLabel(state.offset).toLowerCase()}.`);
      return;
    }
    state.games.forEach((g) => grid.appendChild(gameCard(g)));
  }

  function teamRow(t, g) {
    const lost = g.state === 'post' && !t.winner;
    return el('div.nba-team' + (lost ? '.lost' : '') + (g.state === 'post' && t.winner ? '.won' : ''), null,
      t.logo
        ? el('img.nba-logo', { src: t.logo, alt: '', loading: 'lazy', referrerPolicy: 'no-referrer',
            onerror() { this.replaceWith(el('span.nba-abbr', { style: { background: t.color || '' } }, t.abbr)); } })
        : el('span.nba-abbr', { style: { background: t.color || '' } }, t.abbr),
      el('div.nba-team-name', null, t.name, t.record ? el('span.nba-record', null, t.record) : null),
      g.state !== 'pre' && t.score != null ? el('div.nba-score', null, String(t.score)) : null);
  }

  function statusLine(g) {
    if (g.state === 'in') return el('div.nba-status.live', null, el('span.nba-dot'), 'LIVE · ' + g.detail);
    if (g.state === 'post') return el('div.nba-status.final', null, g.detail || 'Final');
    return el('div.nba-status', null, timeOf(g.date));
  }

  function gameCard(g) {
    const tv = g.national.length ? g.national : g.local;
    const card = el('div.nba-game.' + g.state, { title: `${g.away.full} at ${g.home.full}`, dataset: { id: g.id } },
      statusLine(g),
      teamRow(g.away, g),
      teamRow(g.home, g),
      el('div.nba-tv', null, tv.length ? '📺 ' + tv.join(', ') : g.venue));
    return activatable(card, () => openGame(g.id));
  }

  /* ── Game detail: networks + matching channels ─────────────────────────── */
  function escapeRe(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

  /**
   * A channel matches a network when its name starts with the network name,
   * followed by the end, a "(Country)" suffix or "HD" — so "ESPN" matches
   * "ESPN (United States)" but not "ESPN 2" or "ESPN Deportes".
   */
  function matchChannels(channels, networks) {
    const res = networks.map((n) => new RegExp('^' + escapeRe(n.trim()) + '(\\s*\\(|\\s+hd\\b|$)', 'i'));
    const seen = new Set();
    const out = [];
    channels.forEach((c) => {
      if (seen.has(c.url)) return;
      if (res.some((re) => re.test(c.name))) { seen.add(c.url); out.push(c); }
    });
    // Prefer US feeds.
    return out.sort((a, b) => usRank(a) - usRank(b));
  }
  function usRank(c) { return /united states|\.us@/i.test(c.name + ' ' + c.id) ? 0 : 1; }

  function openGame(id) {
    state.openGameId = id;
    renderModal();
    Hub.openModal('nba-modal', { onClose: () => { state.openGameId = null; } });
  }

  function refreshOpenModal() {
    if (Hub.topModal() !== 'nba-modal') return;
    // Only the scoreboard part changes; keep the channel list and focus as they are.
    const g = state.games.find((x) => x.id === state.openGameId);
    const head = $('#nba-modal-head');
    if (g && head) head.replaceWith(modalHead(g));
  }

  function modalHead(g) {
    return el('div#nba-modal-head.nba-modal-head', null,
      statusLine(g),
      el('div.nba-matchup', null,
        teamBlock(g.away, g),
        el('div.nba-at', null, g.state === 'pre' ? '@' : '–'),
        teamBlock(g.home, g)),
      el('div.nba-facts', null,
        g.state === 'pre' ? dayFromDate(g.date) + ' · ' + timeOf(g.date) : null,
        g.venue ? el('span', null, g.venue) : null));
  }
  function dayFromDate(iso) {
    return new Date(iso).toLocaleDateString([], { weekday: 'long', month: 'short', day: 'numeric' });
  }

  function teamBlock(t, g) {
    return el('div.nba-team-block' + (g.state === 'post' && !t.winner ? '.lost' : ''), null,
      t.logo ? el('img', { src: t.logo, alt: '', referrerPolicy: 'no-referrer' }) : el('span.nba-abbr', null, t.abbr),
      el('div.nba-big-name', null, t.full || t.name),
      t.record ? el('div.nba-record', null, t.record) : null,
      g.state !== 'pre' && t.score != null ? el('div.nba-big-score', null, String(t.score)) : null);
  }

  async function renderModal() {
    const g = state.games.find((x) => x.id === state.openGameId);
    const body = clear($('#nba-modal-body'));
    if (!g) return;
    body.appendChild(modalHead(g));

    const networks = [...g.national, ...g.local];
    body.appendChild(el('div.nba-networks', null,
      el('h3', null, 'Where it\'s on'),
      networks.length
        ? el('div', null,
            g.national.map((n) => el('span.badge.accent', null, n)),
            g.local.map((n) => el('span.badge', null, n)))
        : el('p.nba-muted', null, 'No TV listing yet for this game.')));

    const section = el('div.nba-channels', null, el('h3', null, 'Matching channels'));
    const list = el('div.channel-grid');
    section.appendChild(list);
    body.appendChild(section);

    if (!networks.length) { showStatus(list, 'Nothing to match yet.'); return; }
    showSpinner(list);
    try {
      const channels = await Hub.iptv.loadPlaylist(SPORTS_PLAYLIST);
      if (state.openGameId !== g.id) return;
      const found = matchChannels(channels, networks);
      clear(list);
      if (!found.length) {
        showStatus(list, `None of this game's networks (${networks.join(', ')}) are in the Sports channel list.`);
        return;
      }
      found.slice(0, 24).forEach((c) => list.appendChild(Hub.iptv.channelCard(c)));
    } catch (err) {
      if (state.openGameId === g.id) showStatus(list, 'Could not load channels: ' + err.message, true);
    }
  }

  /* ── Wiring ────────────────────────────────────────────────────────────── */
  function setDay(offset) {
    state.offset = offset;
    document.querySelectorAll('#nba-days .pill').forEach((p) =>
      p.classList.toggle('active', Number(p.dataset.offset) === offset));
    load();
  }

  document.querySelectorAll('#nba-days .pill').forEach((p) =>
    p.addEventListener('click', () => setDay(Number(p.dataset.offset))));
  $('#nba-refresh').addEventListener('click', () => load());

  document.addEventListener('hub:tab', (e) => {
    if (e.detail.tab === 'sports') {
      if (!state.initialized) { state.initialized = true; load(); }
      else load({ quiet: true });
    } else {
      clearTimeout(state.timer);
    }
  });

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && state.initialized && Hub.currentTab === 'sports') load({ quiet: true });
    else clearTimeout(state.timer);
  });

  Hub.nba = { load, matchChannels };
})();
