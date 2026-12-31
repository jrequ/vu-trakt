// Service Trakt : un historique par épisode, des séries découpées en saisons.
(() => {
  const C = globalThis.VuCore;
  const T = globalThis.TraktApi;
  const { tr } = globalThis.VuI18n;
  const { ServiceError, local, once, clearCache, wantedTitle, DAY } = globalThis.VuService;

  const slim = (show) => ({ trakt: show.ids.trakt, slug: show.ids.slug, title: show.title, year: show.year || null });

  async function search(query) {
    const link = query.match(/trakt\.tv\/shows\/([\w-]+)/i);
    if (link) return [{ ...slim(await T.get(`/shows/${link[1]}?extended=full`)), anime: false }];
    const q = query
      .replace(/[+\-&|!(){}[\]^"~*?:\\/]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (!q) return [];
    const res = await T.get(`/search/show?extended=full&limit=12&query=${encodeURIComponent(q)}`);
    return res
      .filter((r) => r.show && r.show.ids)
      .map((r) => ({ ...slim(r.show), anime: (r.show.genres || []).includes('anime') }));
  }

  function structure({ trakt: id }, { maxAge = DAY } = {}) {
    return once(`struct:${id}`, async () => {
      const k = `struct:${id}`;
      const c = await local.get(k);
      if (c && Date.now() - c.at < maxAge) return c.seasons;
      const res = await T.get(`/shows/${id}/seasons?extended=full,episodes`);
      const seasons = res
        .map((s) => ({
          n: s.number,
          eps: (s.episodes || [])
            .map((e) => ({ n: e.number, t: e.title || '', a: e.first_aired || null, abs: e.number_abs || null }))
            .sort((a, b) => a.n - b.n),
        }))
        .filter((s) => s.eps.length)
        .sort((a, b) => a.n - b.n);
      await local.set(k, { at: Date.now(), seasons });
      return seasons;
    });
  }

  // Une seule petite requête dit si l'historique a changé ailleurs (téléphone, autre PC…).
  function activity(force) {
    return once('activity', async () => {
      const a = await local.get('activity');
      if (!force && a && Date.now() - a.at < 60e3) return a.stamp;
      const res = await T.get('/sync/last_activities');
      const stamp = res.episodes.watched_at;
      await local.set('activity', { at: Date.now(), stamp });
      return stamp;
    });
  }

  async function watched(id, force) {
    const stamp = await activity(force);
    return once(`prog:${id}`, async () => {
      const k = `prog:${id}`;
      const c = await local.get(k);
      if (c && c.stamp === stamp && Date.now() - c.at < 10 * 60e3) return c.seen;
      const res = await T.get(`/shows/${id}/progress/watched?hidden=true&specials=true&count_specials=false`);
      const seen = {};
      for (const s of res.seasons || [])
        for (const e of s.episodes || []) if (e.completed) seen[`${s.number}:${e.number}`] = e.last_watched_at || true;
      await local.set(k, { at: Date.now(), stamp, seen });
      return seen;
    });
  }

  async function match(site, req) {
    const t = wantedTitle(req);
    const exactIn = (list, title) => {
      const hits = list.filter((r) => C.norm(r.title) === C.norm(title));
      return (site.anime && hits.find((r) => r.anime)) || hits[0] || null;
    };
    const viaAlias = async (list, title) => {
      for (const r of list.slice(0, 2)) {
        const aliases = await T.get(`/shows/${r.trakt}/aliases`).catch(() => []);
        if (aliases.some((a) => C.norm(a.title) === C.norm(title))) return r;
      }
      return null;
    };

    let show = null,
      season = null,
      sure = true,
      list = [];
    if (!t.season || !t.strong) {
      list = await search(t.full);
      show = exactIn(list, t.full);
    }
    if ((!show && t.base !== t.full) || (!show && t.strong)) {
      list = await search(t.base);
      show = exactIn(list, t.base);
      season = t.season;
    }
    if (!show && list.length) {
      show = await viaAlias(list, season ? t.base : t.full);
      if (!show) {
        const wanted = season ? t.base : t.full;
        const pool = site.anime && list.some((r) => r.anime) ? list.filter((r) => r.anime) : list;
        show = pool.map((r, i) => ({ r, s: C.similarity(r.title, wanted) - i * 0.01 })).sort((a, b) => b.s - a.s)[0].r;
        sure = false;
      }
    }
    if (!show) return { none: true, at: Date.now() };
    const place = C.placeSeason(await structure(show), season, t.part);
    const { anime, ...info } = show;
    return {
      show: info,
      season: place ? place.season : season || 1,
      first: place ? place.first : 1,
      sure: sure && !!place && place.sure,
      loose: !season,
      mode: 'auto',
      at: Date.now(),
    };
  }

  // Envoie les épisodes de uniq ('saison:épisode' -> résultat), puis met à jour l'état déjà lu.
  async function write({ now, uniq, req, reread }) {
    const stamp = new Date().toISOString();
    const seasons = {};
    for (const e of uniq.values()) (seasons[e.s] ||= []).push({ number: e.e, ...(req.seen && { watched_at: stamp }) });
    const id = now.mapping.show.trakt;
    const body = {
      shows: [
        { ids: { trakt: id }, seasons: Object.entries(seasons).map(([n, episodes]) => ({ number: +n, episodes })) },
      ],
    };
    const pk = `prog:${id}`;
    let res;
    try {
      res = await T.post(req.seen ? '/sync/history' : '/sync/history/remove', body);
    } catch (e) {
      await chrome.storage.local.remove(pk);
      throw e;
    }
    const done = (req.seen ? res.added : res.deleted) || {};
    if (req.seen && (done.episodes || 0) < uniq.size) {
      await chrome.storage.local.remove(pk);
      const after = await reread(true);
      if (!done.episodes) throw new ServiceError(tr('errEpisodeNotFound'), 'missing');
      return after;
    }
    const c = await local.get(pk);
    if (c) {
      for (const k of uniq.keys()) {
        if (req.seen) c.seen[k] = stamp;
        else delete c.seen[k];
      }
      await local.set(pk, c);
    }
    for (const e of Object.values(now.eps)) {
      if (e && uniq.has(`${e.s}:${e.e}`)) {
        e.seen = req.seen;
        e.at = req.seen ? stamp : null;
      }
    }
    const seen = (await local.get(pk))?.seen;
    if (seen) now.follow = C.followState(now.mapping, await structure(now.mapping.show), Object.values(now.eps), seen);
    return now;
  }

  async function user() {
    const s = await T.get('/users/settings').catch((e) => {
      if (e.code === 'auth') throw e;
      return null;
    });
    return s?.user?.username || null;
  }

  async function account() {
    const { token, expired, user: known } = await chrome.storage.local.get(['token', 'expired', 'user']);
    if (!token) return { connected: false, expired: !!expired };
    const name = known || (await user());
    if (name && !known) await local.set('user', name);
    return { connected: true, user: name };
  }

  globalThis.TraktService = {
    id: 'trakt',
    prefix: '', // clés d'origine, gardées pour ne pas perdre les réglages existants
    single: false,
    link: (show) => `https://app.trakt.tv/shows/${show.slug}`,
    clientId: T.clientId,
    redirect: T.redirectUri,
    connect: T.connect,
    deviceStart: T.deviceStart,
    devicePoll: T.devicePoll,
    async disconnect() {
      await T.disconnect();
      await clearCache(['prog:', 'activity']);
    },
    clear: () => clearCache(['auto:', 'struct:', 'prog:', 'activity']),
    account,
    search,
    structure,
    match,
    resolve: C.resolve,
    watched: (show, _structure, force) => watched(show.trakt, force),
    write,
  };
})();
