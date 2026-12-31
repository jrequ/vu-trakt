// Service AniList : une fiche par saison, et un seul compteur d'épisodes vus par fiche.
(() => {
  const C = globalThis.VuCore;
  const { tr } = globalThis.VuI18n;
  const { ServiceError, local, once, clearCache, wantedTitle, sleep, HOUR, DAY } = globalThis.VuService;
  const API = 'https://graphql.anilist.co';
  const AUTHORIZE = 'https://anilist.co/api/v2/oauth/authorize';
  const P = 'al:'; // préfixe de tout ce que ce service enregistre
  const clientId = () => globalThis.VuService.clientId('anilist', P + 'clientId');

  // ---------- Appels ----------
  // AniList accepte 30 requêtes par minute (fin 2026) : on s'arrête un peu avant. Les écritures passent devant.
  const PER_MINUTE = 27;
  let sent = [];
  let blockedUntil = 0;
  let pumping = false;
  const queue = [];

  function schedule(fn, urgent) {
    return new Promise((ok, no) => {
      queue[urgent ? 'unshift' : 'push']({ fn, ok, no });
      pump();
    });
  }
  async function pump() {
    if (pumping) return;
    pumping = true;
    while (queue.length) {
      const now = Date.now();
      sent = sent.filter((t) => now - t < 60e3);
      const wait = Math.max(blockedUntil - now, sent.length >= PER_MINUTE ? sent[0] + 60e3 - now : 0);
      if (wait > 0) {
        await sleep(Math.min(wait, 10e3));
        await local.get(P + 'token'); // un appel régulier garde le service worker éveillé pendant l'attente
        continue;
      }
      const job = queue.shift();
      sent.push(now);
      await job.fn().then(job.ok, job.no);
    }
    pumping = false;
  }

  async function expire() {
    await local.remove(P + 'token');
    await local.set(P + 'expired', true);
    throw new ServiceError(tr('errSessionExpired'), 'auth');
  }

  async function send(query, variables, access) {
    const res = await fetch(API, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json', Authorization: `Bearer ${access}` },
      body: JSON.stringify({ query, variables }),
      signal: AbortSignal.timeout(20000),
    }).catch(() => {
      throw new ServiceError(tr('errOffline'), 'network');
    });
    const body = await res.json().catch(() => ({}));
    const error = body.errors?.[0];
    if (res.ok && !error) return body.data;
    const status = error?.status || res.status;
    if (status === 429) {
      const s = parseInt(res.headers.get('Retry-After'), 10) || 60;
      blockedUntil = Date.now() + s * 1000;
      throw new ServiceError(tr('errRateLimit', s), 'rate');
    }
    if (status === 401 || /invalid token/i.test(error?.message || '')) return expire();
    if (status === 404) throw new ServiceError(tr('errNotFound'), 'notfound');
    throw new ServiceError(tr('errService', error?.message || status), 'server');
  }

  async function gql(query, variables = {}, urgent = false) {
    const token = await local.get(P + 'token');
    if (!token) throw new ServiceError(tr('errNotConnected'), 'auth');
    if (token.expires < Date.now()) return expire();
    const run = () => schedule(() => send(query, variables, token.access), urgent);
    // Une requête refusée pour cause de limite n'a pas été exécutée : on peut la relancer après la pause.
    return run().catch((e) => {
      if (e.code === 'rate') return run();
      throw e;
    });
  }

  // ---------- Connexion ----------
  const redirect = () => chrome.identity.getRedirectURL('anilist');

  async function connect() {
    const client_id = await clientId();
    if (!client_id) throw new ServiceError(tr('errNoClientId'), 'config');
    if (!/^\d+$/.test(client_id)) throw new ServiceError(tr('errClientIdNumber'), 'config');
    let back;
    try {
      const url = `${AUTHORIZE}?${new URLSearchParams({ client_id, response_type: 'token' })}`;
      back = new URL(await chrome.identity.launchWebAuthFlow({ url, interactive: true }));
    } catch (e) {
      throw new ServiceError(tr('errSignInStopped', e.message), 'auth');
    }
    const answer = new URLSearchParams(back.hash.slice(1));
    const access = answer.get('access_token');
    if (!access) {
      const denied = [answer, back.searchParams].some((q) => q.get('error') === 'access_denied');
      throw new ServiceError(denied ? tr('errDenied') : tr('errNoCode'), 'auth');
    }
    const expires = Date.now() + (parseInt(answer.get('expires_in'), 10) || 365 * 86400) * 1000;
    const { Viewer } = await send('query { Viewer { id name } }', {}, access);
    await clearCache([P + 'list', P + 'titles', P + 'expired']);
    await local.set(P + 'token', { access, expires, user: { id: Viewer.id, name: Viewer.name } });
  }

  async function account() {
    const token = await local.get(P + 'token');
    if (!token) return { connected: false, expired: !!(await local.get(P + 'expired')) };
    return { connected: true, user: token.user.name };
  }

  // ---------- Fiches ----------
  const MEDIA = `id type format status episodes seasonYear startDate { year } siteUrl synonyms
    title { romaji english native }
    nextAiringEpisode { episode airingAt }
    relations { edges { relationType node { id type format } } }`;
  const SHOWS = ['TV', 'TV_SHORT', 'ONA'];

  const slim = (m) => ({
    id: m.id,
    title: m.title.english || m.title.romaji || m.title.native,
    titles: [...new Set([m.title.romaji, m.title.english, m.title.native, ...(m.synonyms || [])].filter(Boolean))],
    year: m.seasonYear || m.startDate?.year || null,
    format: m.format,
    status: m.status,
    total: m.episodes || null,
    next: m.nextAiringEpisode ? { ep: m.nextAiringEpisode.episode, at: m.nextAiringEpisode.airingAt * 1000 } : null,
    sequel:
      (m.relations?.edges || []).find(
        (e) => e.relationType === 'SEQUEL' && e.node.type === 'ANIME' && SHOWS.includes(e.node.format),
      )?.node.id || null,
  });
  const keep = async (list) => {
    const at = Date.now();
    await chrome.storage.local.set(Object.fromEntries(list.map((m) => [`${P}media:${m.id}`, { ...m, at }])));
    return list;
  };

  function media(id, maxAge = 6 * HOUR) {
    const k = `${P}media:${id}`;
    return once(k, async () => {
      const c = await local.get(k);
      if (c && Date.now() - c.at < (c.status === 'FINISHED' ? 7 * DAY : maxAge)) return c;
      const res = await gql(`query ($id: Int) { Media(id: $id, type: ANIME) { ${MEDIA} } }`, { id });
      return (await keep([slim(res.Media)]))[0];
    });
  }

  const findMedia = async (query) => {
    const res = await gql(
      `query ($q: String) { Page(perPage: 12) { media(search: $q, type: ANIME, sort: SEARCH_MATCH) { ${MEDIA} } } }`,
      { q: query },
    );
    return keep(res.Page.media.map(slim));
  };

  async function search(query) {
    const link = query.match(/anilist\.co\/anime\/(\d+)/i);
    const list = link ? [await media(+link[1])] : query.trim() ? await findMedia(query.trim()) : [];
    return list.map((m) => ({ id: m.id, title: m.title, year: m.year, format: m.format }));
  }

  // Dernier épisode sorti ; null si AniList ne le sait pas.
  function aired(m, now = Date.now()) {
    if (m.next) return now >= m.next.at ? m.next.ep : m.next.ep - 1;
    if (m.status === 'FINISHED') return m.total;
    return m.status === 'NOT_YET_RELEASED' ? 0 : null;
  }

  // La fiche, puis ses suites tant que le site a des numéros plus grands (saisons en plusieurs parties).
  async function structure(show, { maxAge, need = 0 } = {}) {
    const out = [];
    let covered = 0;
    for (let id = show.id; id && out.length < 5;) {
      const m = await media(id, maxAge);
      const released = aired(m);
      // Nombre total inconnu (série en cours) : on accepte tous les numéros.
      const eps = Array.from({ length: m.total || 3000 }, (_, i) => ({
        n: i + 1,
        t: '',
        a: released !== null && i < released ? '2000-01-01' : null,
        abs: null,
      }));
      out.push({ n: out.length + 1, id: m.id, title: m.title, total: m.total, eps });
      covered += eps.length;
      id = need > covered ? m.sequel : null;
    }
    return out;
  }

  // ---------- Correspondance ----------
  async function match(_site, req) {
    const t = wantedTitle(req);
    const byTitle = (m, want) =>
      m.titles.some((title) => {
        const x = C.splitTitle(title);
        const same = C.norm(x.base) === C.norm(want.base) && (x.season || 1) === (want.season || 1);
        return same && (x.part || 1) === (want.part || 1);
      });
    // Titre identique d'abord, puis même titre de base et même saison. Les films et bonus passent après.
    const pick = (list, want) => {
      const exact = req.season ? [] : list.filter((m) => m.titles.some((x) => C.norm(x) === C.norm(want.full)));
      const hits = exact.length ? exact : list.filter((m) => byTitle(m, want));
      const shows = hits.filter((m) => SHOWS.includes(m.format));
      const pool = (shows.length ? shows : hits).sort((a, b) => (b.year || 0) - (a.year || 0));
      return pool.length ? { m: pool[0], sure: pool.length === 1 } : null; // deux versions du même titre : à confirmer
    };
    const done = ({ m, sure }) => ({
      show: { id: m.id, title: m.title, year: m.year },
      season: 1,
      first: 1,
      sure,
      mode: 'auto',
      at: Date.now(),
    });

    // La liste de l'utilisateur suffit souvent, sans aucune recherche.
    let hit = pick(await myTitles(), t);
    if (hit?.sure) return done(hit);
    let list = req.season ? [] : await findMedia(t.full);
    hit = pick(list, t);
    if (!hit && C.norm(t.base) !== C.norm(t.full || '')) list = [...list, ...(await findMedia(t.base))];
    else if (req.season) list = await findMedia(t.base);
    list = [...new Map(list.map((m) => [m.id, m])).values()];
    hit ||= pick(list, t);
    if (hit) return done(hit);

    // Saison au titre différent (« … Final Chapter ») : on suit les suites depuis la première.
    const first = t.season && pick(list, { ...t, full: t.base, season: null, part: null });
    if (first) {
      let m = first.m;
      for (let i = 1; i < Math.min(t.season, 6) && m?.sequel; i++) m = await media(m.sequel);
      return done({ m, sure: false });
    }
    if (!list.length) return { none: true, at: Date.now() };
    const score = (m) => Math.max(...m.titles.map((x) => C.similarity(x, t.full)));
    const best = list.map((m, i) => ({ m, s: score(m) - i * 0.01 })).sort((a, b) => b.s - a.s)[0].m;
    return done({ m: best, sure: false });
  }

  // ---------- Liste de l'utilisateur ----------
  const userId = async () => {
    const token = await local.get(P + 'token');
    if (!token) throw new ServiceError(tr('errNotConnected'), 'auth');
    return token.user.id;
  };
  const listQuery = (fields) =>
    `query ($u: Int) { MediaListCollection(userId: $u, type: ANIME) { lists { entries { ${fields} } } } }`;
  const entriesOf = (res) => res.MediaListCollection.lists.flatMap((l) => l.entries);

  // Titres de toute la liste, une fois par jour.
  const myTitles = () =>
    once(P + 'titles', async () => {
      const c = await local.get(P + 'titles');
      if (c && Date.now() - c.at < DAY) return c.list;
      const res = await gql(listQuery(`media { ${MEDIA} }`), { u: await userId() });
      const list = [...new Map(entriesOf(res).map((e) => [e.media.id, slim(e.media)])).values()];
      await local.set(P + 'titles', { at: Date.now(), list });
      return list;
    });

  const ENTRY = 'mediaId status progress startedAt { year }';
  const slimEntry = (e) => ({ status: e.status, progress: e.progress || 0, started: !!e.startedAt?.year });

  // Compteurs de toute la liste en une requête, relus au plus une fois par minute.
  const entries = () =>
    once(P + 'list', async () => {
      const c = await local.get(P + 'list');
      if (c && Date.now() - c.at < 60e3) return c.entries;
      const res = await gql(listQuery(ENTRY), { u: await userId() });
      const map = Object.fromEntries(entriesOf(res).map((e) => [e.mediaId, slimEntry(e)]));
      await local.set(P + 'list', { at: Date.now(), entries: map });
      return map;
    });
  async function remember(id, entry) {
    const c = (await local.get(P + 'list')) || { at: 0, entries: {} };
    if (entry) c.entries[id] = entry;
    else delete c.entries[id];
    await local.set(P + 'list', c);
  }

  // Avant d'écrire : relit les fiches concernées, car le compteur a pu bouger ailleurs.
  async function freshEntries(ids) {
    await entries();
    const res = await gql(
      `query ($ids: [Int]) { Page(perPage: 10) { media(id_in: $ids, type: ANIME) { id mediaListEntry { ${ENTRY} } } } }`,
      { ids },
      true,
    );
    for (const m of res.Page.media) await remember(m.id, m.mediaListEntry && slimEntry(m.mediaListEntry));
    return (await local.get(P + 'list')).entries;
  }

  const progress = (entry, total) =>
    !entry ? 0 : entry.status === 'COMPLETED' && total ? Math.max(total, entry.progress) : entry.progress;

  async function watched(_show, struct, force) {
    const mine = force ? await freshEntries(struct.map((s) => s.id)) : await entries();
    const seen = {};
    for (const s of struct) for (let i = 1; i <= progress(mine[s.id], s.total); i++) seen[`${s.n}:${i}`] = true;
    return seen;
  }

  // Un compteur ne connaît pas les trous : si l'action touche d'autres épisodes que ceux demandés, on fait confirmer.
  async function write({ now, uniq, req, reread }) {
    const need = Math.max(...req.eps) + now.mapping.first - 1;
    const struct = await structure(now.mapping.show, { need });
    const mine = await entries();
    const changes = [];
    for (const s of struct) {
      const asked = [...uniq.values()].filter((e) => e.s === s.n).map((e) => e.e);
      if (!asked.length) continue;
      const from = progress(mine[s.id], s.total);
      const to = req.seen ? Math.max(...asked) : Math.min(...asked) - 1;
      changes.push({ s, from, to, extra: Math.abs(to - from) > asked.length });
    }
    const surprise = changes.find((c) => c.extra);
    if (surprise && !req.confirmed) {
      const { from, to } = surprise;
      const range = req.seen ? [from + 1, to] : [to + 1, from];
      const text = req.seen ? tr('confirmCounterUp', ...range) : tr('confirmCounterDown', ...range);
      throw new ServiceError(text, 'confirm');
    }
    for (const { s, to } of changes) await save(s, to, mine[s.id], req.seen);
    return reread(false, { eps: req.shown || req.eps });
  }

  async function save(s, to, entry, seen) {
    const complete = seen && !!s.total && to >= s.total;
    // Un revisionnage en cours reste un revisionnage.
    const status = entry?.status === 'REPEATING' ? 'REPEATING' : complete ? 'COMPLETED' : 'CURRENT';
    const d = new Date();
    const today = { year: d.getFullYear(), month: d.getMonth() + 1, day: d.getDate() };
    const variables = { id: s.id, progress: to, status };
    if (seen && !entry?.started && !entry?.progress) variables.start = today;
    if (status === 'COMPLETED') variables.end = today;
    const res = await gql(
      `mutation ($id: Int, $progress: Int, $status: MediaListStatus, $start: FuzzyDateInput, $end: FuzzyDateInput) {
        SaveMediaListEntry(mediaId: $id, progress: $progress, status: $status, startedAt: $start, completedAt: $end) { ${ENTRY} }
      }`,
      variables,
      true,
    );
    await remember(s.id, slimEntry(res.SaveMediaListEntry));
  }

  globalThis.AniListService = {
    id: 'anilist',
    prefix: P,
    single: true, // une fiche = une saison
    link: (show) => `https://anilist.co/anime/${show.id}`,
    clientId,
    redirect,
    connect,
    // AniList n'a pas de révocation par API : l'accès s'enlève depuis les réglages du compte.
    disconnect: () => clearCache(['token', 'expired', 'list', 'titles'].map((k) => P + k)),
    clear: () => clearCache(['auto:', 'media:', 'list', 'titles'].map((k) => P + k)),
    account,
    search,
    structure,
    match,
    resolve: C.resolveChain,
    watched,
    dropped: async (show) => (await entries())[show.id]?.status === 'DROPPED',
    write,
  };
})();
