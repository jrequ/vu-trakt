importScripts('lib/i18n.js', 'lib/core.js', 'lib/trakt.js');
const { tr } = globalThis.VuI18n;
const C = globalThis.VuCore;
const T = globalThis.Trakt;
// Chargés dans les pages des sites suivis, dans cet ordre.
const PAGE_JS = [
  'lib/i18n.js',
  'lib/core.js',
  'content/dom.js',
  'content/widget-css.js',
  'content/picker.js',
  'content/widget.js',
  'content/main.js',
];
const PAGE_CSS = ['content/ticks.css'];
const HOUR = 36e5;
const DAY = 24 * HOUR;

const local = {
  get: async (k) => (await chrome.storage.local.get(k))[k],
  set: (k, v) => chrome.storage.local.set({ [k]: v }),
};
const sync = {
  get: async (k) => (await chrome.storage.sync.get(k))[k],
  set: (k, v) => chrome.storage.sync.set({ [k]: v }),
};

// Regroupe les demandes identiques lancées en même temps.
const flights = new Map();
function once(key, fn) {
  if (!flights.has(key))
    flights.set(
      key,
      fn().finally(() => flights.delete(key)),
    );
  return flights.get(key);
}

// ---------- Sites ----------
async function getSites() {
  const all = await chrome.storage.sync.get(null);
  return Object.keys(all)
    .filter((k) => k.startsWith('site:'))
    .map((k) => all[k])
    .sort((a, b) => a.name.localeCompare(b.name));
}
const origins = (site) => site.hosts.map((h) => `*://*.${h}/*`);
const allowed = (site) => chrome.permissions.contains({ origins: origins(site) });

let registering = Promise.resolve();
function registerSites() {
  registering = registering
    .catch(() => {})
    .then(async () => {
      const matches = [];
      for (const s of await getSites()) if (s.enabled && (await allowed(s))) matches.push(...origins(s));
      const old = await chrome.scripting.getRegisteredContentScripts({ ids: ['vu'] });
      if (old.length) await chrome.scripting.unregisterContentScripts({ ids: ['vu'] });
      if (!matches.length) return;
      await chrome.scripting.registerContentScripts([
        {
          id: 'vu',
          matches: [...new Set(matches)],
          js: PAGE_JS,
          css: PAGE_CSS,
          runAt: 'document_end',
        },
      ]);
    });
  return registering;
}

// Active l'extension dans les onglets déjà ouverts, sans devoir les recharger.
async function injectOpenTabs() {
  for (const site of await getSites()) {
    if (!site.enabled || !(await allowed(site))) continue;
    for (const tab of await chrome.tabs.query({ url: origins(site) })) {
      const target = { tabId: tab.id };
      chrome.scripting.insertCSS({ target, files: PAGE_CSS }).catch(() => {});
      chrome.scripting.executeScript({ target, files: PAGE_JS }).catch(() => {});
    }
  }
}

chrome.runtime.onInstalled.addListener(async ({ reason }) => {
  if (reason === 'install') chrome.runtime.openOptionsPage();
  await registerSites();
  await injectOpenTabs();
});
chrome.runtime.onStartup.addListener(registerSites);
chrome.permissions.onAdded.addListener(() => registerSites().then(injectOpenTabs));
chrome.permissions.onRemoved.addListener(registerSites);
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'sync' && Object.keys(changes).some((k) => k.startsWith('site:'))) registerSites().then(injectOpenTabs);
});

// ---------- Données Trakt ----------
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

function structure(id, maxAge = DAY) {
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

// ---------- Association série du site -> série Trakt ----------
async function autoMatch(site, req) {
  const slugText = C.stripLang(req.slug).replace(/[-_]+/g, ' ');
  // Le titre affiché garde les apostrophes et accents ; on s'en sert s'il ressemble bien à l'URL.
  const hint = (req.hint || '').replace(/\s+/g, ' ').trim();
  const text = hint && !/(…|\.\.\.)$/.test(hint) && C.similarity(hint, slugText) >= 0.6 ? hint : slugText;
  const t = C.splitTitle(text);
  if (req.season) Object.assign(t, { base: t.full, season: req.season, strong: true });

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
  const place = C.placeSeason(await structure(show.trakt), season, t.part);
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

const muteKey = (siteId, key) => `mute:${siteId}:${key}`;
const manualKey = (site, key) => `map:${site.id}:${key}`;
const autoKey = (site, key) => `auto:${site.id}:${key}`;

async function getMapping(site, req) {
  const manual = await sync.get(manualKey(site, req.key));
  if (manual) return manual;
  return once(autoKey(site, req.key), async () => {
    const k = autoKey(site, req.key);
    const c = await local.get(k);
    const ttl = c && c.none ? DAY : c && c.sure ? 30 * DAY : 7 * DAY;
    if (c && Date.now() - c.at < ttl) return c;
    const m = await autoMatch(site, req);
    await local.set(k, m);
    return m;
  });
}

async function siteOf(id) {
  const site = await sync.get('site:' + id);
  if (!site) throw new T.TraktError(tr('errSiteGone'), 'config');
  return site;
}

async function series(req, force) {
  const mapping = await getMapping(await siteOf(req.siteId), req);
  if (mapping.none) return { mapping: null, eps: {} };
  let struct = await structure(mapping.show.trakt);
  const place = () => Object.fromEntries(req.eps.map((ep) => [ep, C.resolve(mapping, struct, ep)]));
  let eps = place();
  if (Object.values(eps).some((e) => !e)) {
    // épisode sorti depuis la dernière lecture ?
    struct = await structure(mapping.show.trakt, HOUR);
    eps = place();
  }
  const seen = await watched(mapping.show.trakt, force);
  for (const e of Object.values(eps)) {
    if (!e) continue;
    const at = seen[`${e.s}:${e.e}`];
    e.seen = !!at;
    e.at = typeof at === 'string' ? at : null;
  }
  const muted = !!(await sync.get(muteKey(req.siteId, req.key)));
  return { mapping, eps, muted, follow: C.followState(mapping, struct, Object.values(eps), seen) };
}

let markChain = Promise.resolve();
function mark(req) {
  const p = markChain.then(async () => {
    // Relit l'état réel juste avant d'écrire pour ne pas créer de visionnage en double.
    const now = await series(req, true);
    if (!now.mapping) throw new T.TraktError(tr('errPickShow'), 'unmapped');
    const uniq = new Map();
    for (const ep of req.eps) {
      const e = now.eps[ep];
      if (e && e.seen !== req.seen) uniq.set(`${e.s}:${e.e}`, e);
    }
    if (!uniq.size) {
      if (req.eps.every((ep) => !now.eps[ep])) throw new T.TraktError(tr('errEpisodeMissing'), 'missing');
      return now;
    }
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
      const after = await series(req, true);
      if (!done.episodes) throw new T.TraktError(tr('errEpisodeNotFound'), 'missing');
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
    if (seen) now.follow = C.followState(now.mapping, await structure(id), Object.values(now.eps), seen);
    return now;
  });
  markChain = p.catch(() => {});
  return p;
}

// ---------- Messages ----------
const handlers = {
  messages: () => globalThis.VuI18n.load(),
  series: (m) => series(m),
  mark,
  search: (m) => search(m.query),
  structure: (m) => structure(m.id, HOUR),
  async setMapping(m) {
    const site = await siteOf(m.siteId);
    await sync.set(manualKey(site, m.key), {
      show: m.show,
      season: m.season,
      first: m.first,
      sure: true,
      mode: 'manual',
    });
  },
  // « Oui, c'est bien elle » : garde la proposition telle quelle.
  async confirm(m) {
    const site = await siteOf(m.siteId);
    const { show, season, first, loose } = await getMapping(site, m);
    await sync.set(manualKey(site, m.key), {
      show,
      season,
      first,
      sure: true,
      ...(loose ? { mode: 'auto', loose } : { mode: 'manual' }),
    });
  },
  // Série abandonnée : on cache son marqueur sans toucher à l'historique.
  async mute(m) {
    const site = await siteOf(m.siteId);
    if (m.muted) await sync.set(muteKey(site.id, m.key), true);
    else await chrome.storage.sync.remove(muteKey(site.id, m.key));
  },
  async account() {
    const { token, expired, user } = await chrome.storage.local.get(['token', 'expired', 'user']);
    if (!token) return { connected: false, expired: !!expired, clientId: await T.clientId() };
    let name = user;
    if (!name) {
      const s = await T.get('/users/settings').catch((e) => {
        if (e.code === 'auth') throw e;
        return null;
      });
      name = s && s.user && s.user.username;
      if (name) await local.set('user', name);
    }
    return { connected: true, user: name || null, clientId: await T.clientId() };
  },
  redirect: () => T.redirectUri(),
  connect: () => T.connect(),
  deviceStart: () => T.deviceStart(),
  devicePoll: (m) => T.devicePoll(m.code),
  async disconnect() {
    await T.disconnect();
    await clearCache(['prog:', 'activity']);
  },
  clearAuto: () => clearCache(['auto:', 'struct:', 'prog:', 'activity']),
  openOptions: () => chrome.runtime.openOptionsPage(),
};

async function clearCache(prefixes) {
  const keys = Object.keys(await chrome.storage.local.get(null)).filter((k) => prefixes.some((p) => k.startsWith(p)));
  await chrome.storage.local.remove(keys);
}

// Les pages web n'ont accès qu'à ces actions ; la gestion du compte reste réservée aux pages de l'extension.
const FROM_PAGES = new Set([
  'messages',
  'series',
  'mark',
  'search',
  'structure',
  'setMapping',
  'confirm',
  'mute',
  'openOptions',
]);

chrome.runtime.onMessage.addListener((m, sender, reply) => {
  const internal = (sender.url || '').startsWith(chrome.runtime.getURL(''));
  if (!m || !Object.hasOwn(handlers, m.do) || (!internal && !FROM_PAGES.has(m.do))) return false;
  globalThis.VuI18n.load()
    .then(() => handlers[m.do](m))
    .then(
      (data) => reply({ ok: true, data: data ?? null }),
      (e) => {
        if (!(e instanceof T.TraktError)) console.error(e);
        reply({ ok: false, error: e.message, code: e.code || 'unknown' });
      },
    );
  return true;
});
