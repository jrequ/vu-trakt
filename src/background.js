importScripts(
  'config.js',
  'lib/i18n.js',
  'lib/core.js',
  'lib/service.js',
  'services/trakt-api.js',
  'services/trakt.js',
  'services/anilist.js',
);
const { tr } = globalThis.VuI18n;
const { ServiceError, local, sync, once, HOUR, DAY } = globalThis.VuService;
const C = globalThis.VuCore;
const SERVICES = { trakt: globalThis.TraktService, anilist: globalThis.AniListService };
const current = async () => SERVICES[await sync.get('service')] || SERVICES.trakt;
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

// ---------- Association série du site -> série du service ----------
// Chaque service range ses associations sous son propre préfixe : en changer n'efface rien.
const muteKey = (siteId, key) => `mute:${siteId}:${key}`;
const manualKey = (svc, site, key) => `${svc.prefix}map:${site.id}:${key}`;

async function getMapping(svc, site, req) {
  const manual = await sync.get(manualKey(svc, site, req.key));
  if (manual) return manual;
  const k = `${svc.prefix}auto:${site.id}:${req.key}`;
  return once(k, async () => {
    const c = await local.get(k);
    const ttl = c && c.none ? DAY : c && c.sure ? 30 * DAY : 7 * DAY;
    if (c && Date.now() - c.at < ttl) return c;
    const m = await svc.match(site, req);
    await local.set(k, m);
    return m;
  });
}

async function siteOf(id) {
  const site = await sync.get('site:' + id);
  if (!site) throw new ServiceError(tr('errSiteGone'), 'config');
  return site;
}

async function series(req, force) {
  const svc = await current();
  let mapping = await getMapping(svc, await siteOf(req.siteId), req);
  if (mapping.none) return { mapping: null, eps: {} };
  const need = mapping.first - 1 + Math.max(0, ...req.eps);
  let struct = await svc.structure(mapping.show, { need });
  const place = () => Object.fromEntries(req.eps.map((ep) => [ep, svc.resolve(mapping, struct, ep)]));
  let eps = place();
  if (Object.values(eps).some((e) => !e)) {
    // épisode sorti depuis la dernière lecture ?
    struct = await svc.structure(mapping.show, { need, maxAge: HOUR });
    eps = place();
  }
  const seen = await svc.watched(mapping.show, struct, force);
  for (const e of Object.values(eps)) {
    if (!e) continue;
    const at = seen[`${e.s}:${e.e}`];
    e.seen = !!at;
    e.at = typeof at === 'string' ? at : null;
  }
  // La suite est une autre fiche : une supposition, à faire confirmer une fois.
  if (svc.single && !mapping.spill && Object.values(eps).some((e) => e && e.s > 1))
    mapping = { ...mapping, sure: false };
  const muted = !!(await sync.get(muteKey(req.siteId, req.key)));
  const dropped = !!(await svc.dropped?.(mapping.show));
  return {
    mapping,
    eps,
    muted,
    single: svc.single,
    link: svc.link(mapping.show),
    follow: dropped ? null : C.followState(mapping, struct, Object.values(eps), seen),
  };
}

let markChain = Promise.resolve();
function mark(req) {
  const p = markChain.then(async () => {
    // Relit l'état réel juste avant d'écrire : pas de visionnage en double, pas de compteur qui recule par erreur.
    const svc = await current();
    const now = await series(req, true);
    if (!now.mapping) throw new ServiceError(tr('errPickShow'), 'unmapped');
    const uniq = new Map();
    for (const ep of req.eps) {
      const e = now.eps[ep];
      if (e && e.seen !== req.seen) uniq.set(`${e.s}:${e.e}`, e);
    }
    if (!uniq.size) {
      if (req.eps.every((ep) => !now.eps[ep])) throw new ServiceError(tr('errEpisodeMissing'), 'missing');
      // Compteur avancé ailleurs entre-temps : les autres cases ont pu changer aussi.
      return svc.single ? series({ ...req, eps: req.shown || req.eps }) : now;
    }
    return svc.write({ now, uniq, req, reread: (force, extra) => series({ ...req, ...extra }, force) });
  });
  markChain = p.catch(() => {});
  return p;
}

// ---------- Messages ----------
const handlers = {
  messages: () => globalThis.VuI18n.load(),
  series: (m) => series(m),
  mark,
  search: async (m) => (await current()).search(m.query),
  async structure(m) {
    const svc = await current();
    return { single: svc.single, seasons: await svc.structure(m.show, { maxAge: HOUR }) };
  },
  async setMapping(m) {
    const { show, season, first } = m;
    const key = manualKey(await current(), await siteOf(m.siteId), m.key);
    await sync.set(key, { show, season, first, sure: true, mode: 'manual' });
  },
  // « Oui, c'est bien elle » : garde la proposition telle quelle.
  async confirm(m) {
    const svc = await current();
    const site = await siteOf(m.siteId);
    const { show, season, first, loose } = await getMapping(svc, site, m);
    await sync.set(manualKey(svc, site, m.key), {
      show,
      season,
      first,
      sure: true,
      ...(svc.single && { spill: true }),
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
    const svc = await current();
    return {
      ...(await svc.account()),
      service: svc.id,
      redirect: svc.redirect(),
      hasDefaultClientId: !!globalThis.VuConfig.clientIds[svc.id],
    };
  },
  connect: async () => (await current()).connect(),
  deviceStart: async () => (await current()).deviceStart(),
  devicePoll: async (m) => (await current()).devicePoll(m.code),
  disconnect: async () => (await current()).disconnect(),
  clearAuto: async () => (await current()).clear(),
  openOptions: () => chrome.runtime.openOptionsPage(),
};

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
        if (!(e instanceof ServiceError)) console.error(e);
        reply({ ok: false, error: e.message, code: e.code || 'unknown', data: e.data });
      },
    );
  return true;
});
