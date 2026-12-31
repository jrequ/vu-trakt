// Outils communs aux services (Trakt, AniList).
(() => {
  const C = globalThis.VuCore;

  // code : dit à l'interface comment réagir ('auth', 'config', 'confirm'…). data : détails pour l'affichage.
  class ServiceError extends Error {
    constructor(message, code, data) {
      super(message);
      this.code = code;
      this.data = data;
    }
  }

  const store = (area) => ({
    get: async (k) => (await area.get(k))[k],
    set: (k, v) => area.set({ [k]: v }),
    remove: (k) => area.remove(k),
  });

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

  async function clearCache(prefixes) {
    const all = await chrome.storage.local.get(null);
    await chrome.storage.local.remove(Object.keys(all).filter((k) => prefixes.some((p) => k.startsWith(p))));
  }

  // Titre à chercher. Le titre affiché garde les apostrophes et accents ; on s'en sert s'il ressemble bien à l'URL.
  function wantedTitle(req) {
    const slugText = C.stripLang(req.slug).replace(/[-_]+/g, ' ');
    const hint = (req.hint || '').replace(/\s+/g, ' ').trim();
    const text = hint && !/(…|\.\.\.)$/.test(hint) && C.similarity(hint, slugText) >= 0.6 ? hint : slugText;
    const t = C.splitTitle(text);
    if (req.season) Object.assign(t, { base: t.full, season: req.season, strong: true });
    return t;
  }

  async function clientId(service, key) {
    const own = ((await chrome.storage.sync.get(key))[key] || '').trim();
    return own || globalThis.VuConfig.clientIds[service];
  }

  globalThis.VuService = {
    ServiceError,
    local: store(chrome.storage.local),
    sync: store(chrome.storage.sync),
    once,
    clearCache,
    wantedTitle,
    clientId,
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    HOUR: 36e5,
    DAY: 24 * 36e5,
  };
})();
