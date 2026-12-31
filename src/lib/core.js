// Fonctions pures partagées par le service worker, les pages web et les réglages :
// lecture des URL, devinette de saison, comparaison de titres, numérotation.
(() => {
  const LANGS = 'vostfr|vostfree|vostf|vosta|vost|vff|vfq|vf|vo|multi|sub|dub|raw';

  // ---------- Modèles d'URL ----------
  // Jokers : {series} {season} {ep} {lang} {*}. Un modèle « re:… » est une expression régulière.
  // Les noms français {serie} {saison} {langue} restent acceptés.
  const ALIASES = { serie: 'series', saison: 'season', langue: 'lang' };
  const TOKENS = {
    series: '(?<series>[^/?#&]+)',
    season: '(?<![0-9])(?<season>\\d{1,2})(?![0-9])',
    ep: '(?<![0-9])(?<ep>\\d{1,5})(?![0-9])',
    lang: `(?<lang>${LANGS})(?![a-z])`,
    '*': '[^/?#&]*',
  };
  const cache = new Map();
  // Ce fichier n'affiche rien : il renvoie des clés de traduction, avec leurs arguments.
  const problem = (key, ...args) => Object.assign(new Error(key), { text: [key, ...args] });

  function compile(pattern) {
    pattern = (pattern || '').trim();
    if (cache.has(pattern)) return cache.get(pattern);
    let re;
    if (pattern.startsWith('re:')) {
      re = new RegExp(pattern.slice(3), 'i');
    } else {
      const used = new Set();
      const body = pattern
        .replace(/\/+$/, '')
        .split(/(\{[^}]*\})/)
        .map((part) => {
          const m = part.match(/^\{([^}]*)\}$/);
          if (!m) return part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
          const raw = m[1].trim().toLowerCase();
          const name = ALIASES[raw] || raw;
          if (!Object.hasOwn(TOKENS, name)) throw problem('errWildcard', part);
          if (name === '*') return TOKENS['*'];
          if (used.has(name)) return `\\k<${name}>`;
          used.add(name);
          return TOKENS[name];
        })
        .join('');
      re = new RegExp(`^${body}/?$`, 'i');
    }
    cache.set(pattern, re);
    return re;
  }

  function validatePattern(pattern, needsEpisode) {
    if (!pattern || !pattern.trim()) return ['errPatternEmpty'];
    try {
      compile(pattern);
    } catch (e) {
      return e.text || ['errRegex', e.message];
    }
    if (!/\{series?\}|\?<series?>/i.test(pattern)) return ['errPatternMissing', '{series}'];
    if (needsEpisode && !/\{ep\}|\?<ep>/i.test(pattern)) return ['errPatternMissing', '{ep}'];
    return null;
  }

  function run(pattern, url) {
    if (!pattern) return null;
    const usesQuery = pattern.startsWith('re:') || pattern.includes('?');
    let target = url.pathname + (usesQuery ? url.search : '');
    try {
      target = decodeURIComponent(target);
    } catch {
      /* URL mal encodée : on garde tel quel */
    }
    try {
      return compile(pattern).exec(target);
    } catch {
      return null;
    }
  }

  const cleanHost = (h) =>
    h
      .trim()
      .toLowerCase()
      .replace(/^[a-z]+:\/\//, '')
      .replace(/[/?#].*$/, '')
      .replace(/^www\./, '');
  const hostMatches = (site, hostname) => {
    const h = cleanHost(hostname);
    return site.hosts.some((s) => h === s || h.endsWith('.' + s));
  };

  const stripLang = (slug) => slug.replace(new RegExp(`[-_ ]+(?:${LANGS})$`, 'i'), '');

  // Certains sites oublient la langue sur une partie des épisodes : « foo-07/ » au lieu de « foo-07-vostfr/ ».
  // On réessaie sans elle. L'adresse doit alors finir juste après le numéro, pour ne pas lire « foo-2-film » comme l'épisode 2.
  function runWithoutLang(pattern, url) {
    if (!pattern || pattern.startsWith('re:')) return null;
    const shorter = pattern.replace(/[-_]\{(?:lang|langue)\}(?:\{\*\})?/i, '');
    if (shorter === pattern) return null;
    const m = run(shorter, url);
    const name = m && (m.groups.series || m.groups.serie);
    // « foo-2/foo-2/ » : le nombre est celui de la série, pas un épisode.
    const last = url.pathname.split('/').filter(Boolean).pop();
    return name && stripLang(last.toLowerCase()) !== stripLang(name.toLowerCase()) ? m : null;
  }

  // -> null | { type, slug, key, season, ep }
  function classify(site, href) {
    let url;
    try {
      url = new URL(href);
    } catch {
      return null;
    }
    if (!/^https?:$/.test(url.protocol) || !hostMatches(site, url.hostname)) return null;
    let type = 'episode';
    let m = run(site.episodePattern, url) || runWithoutLang(site.episodePattern, url);
    if (!m) {
      type = 'series';
      m = run(site.seriesPattern, url);
    }
    const g = m && m.groups;
    const name = g && (g.series || g.serie);
    if (!name) return null;
    const slug = name.toLowerCase();
    const seasonText = g.season || g.saison;
    const season = seasonText ? parseInt(seasonText, 10) : null;
    const ep = type === 'episode' && g.ep ? parseInt(g.ep, 10) : null;
    if (type === 'episode' && ep === null) return null;
    // VF et VOSTFR d'une même série partagent la même association.
    const key = stripLang(slug) + (season !== null ? `~s${season}` : '');
    return { type, slug, key, season, ep };
  }

  // ---------- Détection automatique des modèles depuis deux exemples ----------
  function guessPatterns(seriesHref, episodeHref) {
    const parts = (u) =>
      u.pathname
        .split('/')
        .filter(Boolean)
        .map((s) => {
          try {
            return decodeURIComponent(s);
          } catch {
            return s;
          }
        });
    const e = new URL(episodeHref);
    const es = parts(e);
    let slug = null;
    let seriesPattern = '';
    if (seriesHref) {
      const s = parts(new URL(seriesHref));
      if (!s.length) throw problem('errSeriesUrl');
      slug = s[s.length - 1];
      seriesPattern = '/' + [...s.slice(0, -1), '{series}'].join('/') + '/';
    }
    let seriesUsed = false;
    if (slug) {
      const i = es.findIndex((p) => p.toLowerCase() === slug.toLowerCase());
      if (i >= 0) {
        es[i] = '{series}';
        seriesUsed = true;
      }
    }
    for (let i = 0; i < es.length; i++) es[i] = es[i].replace(/^(saison|season|s)([-_]?)(\d{1,2})$/i, '$1$2{season}');

    const markEp = (text) => {
      const langAt = text.search(new RegExp(`[-_](?:${LANGS})(?![a-z])`, 'i'));
      const head = langAt >= 0 ? text.slice(0, langAt) : text;
      const m = head.match(/^(.*?)(\d+)(\D*)$/s) && head.match(/^(.*\D|)(\d+)(\D*)$/s);
      if (!m) return null;
      let before = m[1];
      let after = m[3];
      if (langAt >= 0) after += text[langAt] + '{lang}{*}';
      else if (after) after = '{*}';
      const word = before.match(/[-_](?:episode|épisode|ep|e)[-_]?$/i);
      const sep = word ? word[0] : (before.match(/[-_]$/) || [''])[0];
      const lead = before.slice(0, before.length - sep.length);
      if (lead) {
        if (seriesUsed) before = '{*}' + sep;
        else {
          before = '{series}' + sep;
          seriesUsed = true;
        }
      }
      return before + '{ep}' + after;
    };

    let done = false;
    for (let i = es.length - 1; i >= 0 && !done; i--) {
      if (es[i].includes('{')) continue;
      const r = markEp(es[i]);
      if (r) {
        es[i] = r;
        done = true;
      }
    }
    let query = '';
    if (!done) {
      for (const [k, v] of e.searchParams) {
        if (/^(e|ep|episode)$/i.test(k) && /^\d+$/.test(v)) {
          query = `?${k}={ep}`;
          done = true;
          break;
        }
      }
    }
    if (!done) throw problem('errNoEpisodeInUrl');
    if (!seriesUsed) {
      const i = es
        .map((p, n) => [p, n])
        .filter(([p]) => !p.includes('{'))
        .map(([, n]) => n)
        .pop();
      if (i === undefined) throw problem('errNoSeriesInUrl');
      es[i] = '{series}';
      if (!seriesPattern) seriesPattern = '/' + es.slice(0, i + 1).join('/') + '/';
    }
    return { seriesPattern, episodePattern: '/' + es.join('/') + (query || '/') };
  }

  // ---------- Titres ----------
  const norm = (s) =>
    (s || '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/['’‘`´]/g, '')
      .replace(/&/g, ' and ')
      .replace(/[^\p{L}\p{N}]+/gu, ' ')
      .trim();

  const tokens = (s) => new Set(norm(s).split(' ').filter(Boolean));
  function similarity(a, b) {
    const A = tokens(a),
      B = tokens(b);
    if (!A.size || !B.size) return 0;
    let n = 0;
    for (const t of A) if (B.has(t)) n++;
    return (2 * n) / (A.size + B.size);
  }

  const ROMAN = { ii: 2, iii: 3, iv: 4, v: 5 };
  // « Titre 2 », « Titre Saison 2 », « Titre 2nd Season », « Titre III », « Titre 2 Part 2 »…
  // strong = l'URL dit explicitement « saison ». Sinon le chiffre peut faire partie du nom.
  function splitTitle(text) {
    const full = text.replace(new RegExp(`[\\s([]+(?:${LANGS})[\\s)\\]]*$`, 'i'), '').trim();
    let base = full,
      season = null,
      strong = false,
      part = null,
      m;
    if ((m = base.match(/^(.+?)[\s:,-]+(?:part|partie|cour)[\s-]*(\d)$/i))) {
      base = m[1];
      part = +m[2];
    }
    if (
      (m = base.match(/^(.+?)[\s:,(-]+(?:saison|season|s)[\s-]*(\d{1,2})\)?$/i)) ||
      (m = base.match(/^(.+?)[\s:,(-]+(\d{1,2})(?:st|nd|rd|th|er|e|eme|ème|ere)[\s-]+(?:season|saison)\)?$/i))
    ) {
      base = m[1];
      season = +m[2];
      strong = true;
    } else if ((m = base.match(/^(.+?)[\s:-]+(\d{1,2})$/)) && +m[2] >= 2 && +m[2] <= 30) {
      base = m[1];
      season = +m[2];
    } else if ((m = base.match(/^(.+?)\s+(ii|iii|iv|v)$/i))) {
      base = m[1];
      season = ROMAN[m[2].toLowerCase()];
    }
    return { full, base: base.trim(), season, strong, part };
  }

  // ---------- Numérotation site -> Trakt ----------
  // structure : [{ n: saison, eps: [{ n, t: titre, a: diffusion, abs }] }]
  const flat = (structure) => structure.filter((s) => s.n > 0).flatMap((s) => s.eps.map((e) => ({ ...e, s: s.n })));

  function byAbsolute(structure, ep) {
    const all = flat(structure);
    const continued = structure.some((s) => s.n > 1 && s.eps[0] && s.eps[0].n > 1);
    return (continued && all.find((e) => e.n === ep)) || all.find((e) => e.abs === ep) || all[ep - 1] || null;
  }

  // mapping : { season: n | 'abs', first: n° Trakt de l'épisode 1 du site, mode }
  function resolve(mapping, structure, ep) {
    if (mapping.season === 'abs') {
      const hit = byAbsolute(structure, ep);
      return hit ? { s: hit.s, e: hit.n, title: hit.t, aired: hit.a } : null;
    }
    const season = structure.find((s) => s.n === mapping.season);
    if (!season) return null;
    const n = mapping.first - 1 + ep;
    const hit = season.eps.find((e) => e.n === n);
    if (hit) return { s: season.n, e: n, title: hit.t, aired: hit.a };
    // Série sans saison dans son nom et numéro trop grand : numérotation continue.
    if (mapping.mode === 'auto' && mapping.loose && ep > season.eps.length)
      return resolve({ season: 'abs' }, structure, ep);
    return null;
  }

  // Services où chaque saison est une fiche à part : structure = la fiche, puis ses suites.
  // Un numéro trop grand pour la fiche continue dans la suivante.
  function resolveChain(mapping, structure, ep) {
    let n = mapping.first - 1 + ep;
    if (n < 1) return null;
    for (const s of structure) {
      if (n <= s.eps.length) return { s: s.n, e: n, entry: s.title, title: '', aired: s.eps[n - 1].a };
      n -= s.eps.length;
    }
    return null;
  }

  // Série suivie = au moins un épisode vu. 'behind' : un épisode déjà diffusé reste à voir après le dernier vu.
  // 'current' : à jour. null : pas commencée. seen : { 'saison:épisode': … }, eps : résultats de resolve().
  function followState(mapping, structure, eps, seen, now = Date.now()) {
    const whole = mapping.season === 'abs' || eps.some((e) => e && e.s !== mapping.season);
    const list = whole
      ? flat(structure)
      : flat(structure.filter((s) => s.n === mapping.season)).filter((e) => e.n >= mapping.first);
    const last = list.findLastIndex((e) => seen[`${e.s}:${e.n}`]);
    if (last < 0) return null;
    return list.slice(last + 1).some((e) => e.a && Date.parse(e.a) <= now) ? 'behind' : 'current';
  }

  // Trakt regroupe souvent plusieurs « saisons » d'un anime dans une seule :
  // on coupe la liste à chaque pause de diffusion de plus de 45 jours.
  function runs(eps) {
    const out = [];
    let prev = null;
    for (const e of eps) {
      const t = e.a ? Date.parse(e.a) : null;
      if (!out.length || (t && prev && t - prev > 45 * 864e5)) out.push(e.n);
      if (t) prev = t;
    }
    return out;
  }

  // Choisit saison + premier épisode à partir de la saison devinée dans le nom.
  function placeSeason(structure, season, part) {
    const wanted = season || 1;
    const s = structure.find((x) => x.n === wanted);
    if (s && s.eps.length) {
      if (part > 1) {
        const r = runs(s.eps);
        return { season: wanted, first: r[part - 1] || s.eps[0].n, sure: false };
      }
      return { season: wanted, first: s.eps[0].n, sure: true };
    }
    const s1 = structure.find((x) => x.n === 1);
    if (!s1 || !s1.eps.length) return null;
    const r = runs(s1.eps);
    return { season: 1, first: r[wanted - 1] || 1, sure: false };
  }

  globalThis.VuCore = {
    classify,
    compile,
    validatePattern,
    guessPatterns,
    cleanHost,
    hostMatches,
    stripLang,
    norm,
    similarity,
    splitTitle,
    resolve,
    resolveChain,
    followState,
    runs,
    placeSeason,
  };
})();
