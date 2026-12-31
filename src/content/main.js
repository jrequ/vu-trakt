// Repère les épisodes dans la page et tient les cases à jour.
(() => {
  const C = globalThis.VuCore;
  const { tr } = globalThis.VuI18n;
  const { h, icon, CHECK, CROSS, HELP, BOOKMARK } = globalThis.VuDom;
  // Déjà actif sur cette page ? (l'injection manuelle et l'injection auto peuvent se croiser)
  if (globalThis.__vuAlive && globalThis.__vuAlive()) return;
  let alive = true;
  const here = () => {
    try {
      return alive && !!chrome.runtime.id;
    } catch {
      return false;
    }
  };
  globalThis.__vuAlive = here;
  document.querySelectorAll('.vu-tick, .vu-follow, vu-widget').forEach((e) => e.remove());

  const state = {
    site: null, // réglages du site courant
    page: null, // classification de l'URL courante
    href: '',
    lastLoad: 0,
    showFollow: true,
    blocker: null, // erreur qui concerne tout le site (compte non connecté…)
    groups: new Map(), // key -> { key, slug, season, hint, eps:Set, ticks:Set, data, error, loading }
  };
  let links = new WeakMap(); // <a> -> { href, node, set }

  async function ask(msg) {
    let r;
    try {
      r = await chrome.runtime.sendMessage(msg);
    } catch {
      if (!here()) {
        stop();
        throw Object.assign(new Error(tr('errReload')), { code: 'reload' });
      }
      throw Object.assign(new Error(tr('errNoAnswer')), { code: 'network' });
    }
    if (!r) throw Object.assign(new Error(tr('errNoAnswer')), { code: 'network' });
    if (!r.ok) throw Object.assign(new Error(r.error), { code: r.code });
    return r.data;
  }

  // ---------- Lecture de la page ----------
  function groupFor(c) {
    let g = state.groups.get(c.key);
    if (!g) {
      g = {
        key: c.key,
        slug: c.slug,
        season: c.season,
        hint: '',
        eps: new Set(),
        ticks: new Set(),
        marks: new Set(),
        data: null,
        error: null,
        loading: false,
        asked: null, // épisodes déjà demandés ; '' = série sans épisode affiché
      };
      state.groups.set(c.key, g);
    }
    return g;
  }
  const request = (g, extra) => ({
    siteId: state.site.id,
    key: g.key,
    slug: g.slug,
    season: g.season,
    hint: g.hint,
    eps: [...g.eps],
    ...extra,
  });
  const setHint = (g, text) => {
    text = (text || '').replace(/\s+/g, ' ').trim();
    if (text.length > g.hint.length && text.length <= 140 && C.similarity(text, g.slug.replace(/[-_]+/g, ' ')) >= 0.5)
      g.hint = text;
  };

  // Lien qui affiche le titre d'une autre série : ni vignette, ni « Voir plus », ni retour à la série en cours.
  function isTitle(a, c) {
    const text = a.textContent.trim();
    if (!/\p{L}/u.test(text) || state.page?.key === c.key) return false;
    return (
      !!a.closest('h1, h2, h3, h4, h5, h6') || C.similarity(text, C.stripLang(c.slug).replace(/[-_]+/g, ' ')) >= 0.5
    );
  }

  function scan() {
    if (!here()) return stop();
    if (location.href !== state.href) {
      state.href = location.href;
      state.page = C.classify(state.site, state.href);
      state.groups.clear();
      links = new WeakMap();
      document.querySelectorAll('.vu-tick, .vu-follow').forEach((t) => t.remove());
      widget.close();
    }
    if (state.page) {
      const g = groupFor(state.page);
      // Les épisodes précédents servent à proposer « Marquer 1 à N ».
      if (state.page.ep !== null) for (let i = Math.min(1, state.page.ep); i <= state.page.ep; i++) g.eps.add(i);
      if (state.page.type === 'series') setHint(g, document.querySelector('h1')?.textContent);
    }
    for (const a of document.querySelectorAll('a[href]')) {
      const known = links.get(a);
      if (known && known.href === a.href && (!known.node || (known.node.isConnected && a.contains(known.node))))
        continue;
      if (known?.node) {
        known.node.remove();
        known.set.delete(known.node);
      }
      const c = C.classify(state.site, a.href);
      const rec = { href: a.href, node: null, set: null };
      links.set(a, rec);
      if (!c) continue;
      if (c.type === 'series') {
        if (state.groups.has(c.key) || /\D/.test(a.textContent.trim())) setHint(groupFor(c), a.textContent);
        if (state.showFollow && isTitle(a, c)) {
          const g = groupFor(c);
          rec.set = g.marks;
          rec.node = makeMark(g);
          a.prepend(rec.node);
        }
        continue;
      }
      // Seuls les liens qui affichent le numéro reçoivent une case : ni vignette, ni « Suivant », ni « Dernier EP ».
      if (!new RegExp(`(^|\\D)0*${c.ep}(\\D|$)`).test(a.textContent)) continue;
      const g = groupFor(c);
      g.eps.add(c.ep);
      rec.set = g.ticks;
      rec.node = makeTick(g, c.ep);
      a.prepend(rec.node);
    }
    for (const g of state.groups.values()) if (g.eps.size || (state.page && state.page.key === g.key)) load(g);
    widget.render();
  }

  async function load(g, force) {
    const sig = [...g.eps].sort((a, b) => a - b).join();
    if (g.loading || (!force && g.asked === sig)) return;
    g.loading = true;
    g.asked = sig;
    try {
      g.data = await ask(request(g, { do: 'series' }));
      g.error = null;
      state.blocker = null;
      state.lastLoad = Date.now();
    } catch (e) {
      g.error = e;
      if (['auth', 'config', 'locked'].includes(e.code)) state.blocker = e;
    }
    g.loading = false;
    if (state.groups.get(g.key) !== g) return;
    paint(g);
    if ([...g.eps].sort((a, b) => a - b).join() !== sig) load(g);
  }

  const reload = (g) => load(g, true);
  function reloadAll() {
    for (const g of state.groups.values()) if (g.asked !== null) load(g, true);
  }

  // ---------- Cases dans les listes ----------
  function makeTick(g, ep) {
    const t = h('span', { class: 'vu-tick', role: 'checkbox', tabindex: '0', 'data-s': 'busy' });
    t.vuEp = ep;
    const act = (e) => {
      if (e.type === 'keydown' && e.key !== 'Enter' && e.key !== ' ') return;
      e.preventDefault();
      e.stopPropagation();
      if (e.type === 'click' || e.type === 'keydown') tickClick(g, t);
    };
    for (const type of ['click', 'keydown', 'mousedown', 'pointerdown', 'auxclick']) t.addEventListener(type, act);
    g.ticks.add(t);
    paintTick(g, t);
    return t;
  }

  function stateOf(g, ep) {
    if (g.pending?.has(ep)) return 'busy';
    if (!g.data) return g.error ? 'unknown' : 'busy';
    if (!g.data.mapping || !g.data.eps[ep]) return ep in g.data.eps || !g.data.mapping ? 'unknown' : 'busy';
    if (g.data.eps[ep].seen) return 'seen';
    return g.data.mapping.sure ? 'unseen' : 'unsure';
  }

  function paintTick(g, t) {
    let s = stateOf(g, t.vuEp);
    if (t.vuUndo && s === 'seen') s = 'undo';
    if (t.dataset.s === s && t.firstChild) return;
    t.dataset.s = s;
    t.setAttribute('aria-checked', s === 'seen' || s === 'undo' ? 'true' : 'false');
    const label = {
      busy: tr('loading'),
      seen: tr('tickSeen', t.vuEp),
      undo: tr('tickUndo'),
      unseen: tr('tickUnseen', t.vuEp),
      unsure: tr('tickUnsure'),
      unknown: g.error ? g.error.message : tr('tickUnknown'),
    }[s];
    t.title = label;
    t.setAttribute('aria-label', label);
    t.replaceChildren(icon(s === 'undo' ? CROSS : s === 'unknown' || s === 'unsure' ? HELP : CHECK));
  }

  // Marque-page devant le titre des séries suivies : plein s'il reste à voir, vide si on est à jour.
  function makeMark(g) {
    const m = h('span', { class: 'vu-follow', role: 'img' });
    m.append(icon(BOOKMARK));
    g.marks.add(m);
    paintMark(g, m);
    return m;
  }

  function paintMark(g, m) {
    const s = g.data && !g.data.muted && g.data.mapping?.sure ? g.data.follow || 'none' : 'none';
    if (m.dataset.s === s) return;
    m.dataset.s = s;
    m.title = s === 'none' ? '' : s === 'behind' ? tr('followBehind') : tr('followCurrent');
    m.setAttribute('aria-label', m.title);
  }

  function paint(g) {
    for (const t of g.ticks) paintTick(g, t);
    for (const m of g.marks) paintMark(g, m);
    widget.render();
  }

  function tickClick(g, t) {
    const s = stateOf(g, t.vuEp);
    if (s === 'busy') return;
    if (s === 'unknown' || s === 'unsure') {
      if (g.error) {
        if (state.blocker) ask({ do: 'openOptions' });
        else reload(g);
        return;
      }
      widget.open(g, t.vuEp);
      return;
    }
    if (s === 'seen' && !t.vuUndo) {
      t.vuUndo = setTimeout(() => {
        t.vuUndo = null;
        paintTick(g, t);
      }, 3000);
      paintTick(g, t);
      return;
    }
    clearTimeout(t.vuUndo);
    t.vuUndo = null;
    mark(g, [t.vuEp], s !== 'seen');
  }

  async function mark(g, eps, seen, confirmed) {
    g.pending = new Set([...(g.pending || []), ...eps]);
    widget.message = null;
    paint(g);
    try {
      const data = await ask(request(g, { do: 'mark', eps, seen, confirmed, shown: [...g.eps] }));
      g.data = { ...data, eps: { ...g.data?.eps, ...data.eps } };
      g.error = null;
    } catch (e) {
      if (e.code === 'confirm') widget.askConfirm(g, eps, seen, e.message);
      else widget.message = e.message;
    }
    for (const ep of eps) g.pending.delete(ep);
    paint(g);
  }

  const widget = globalThis.createWidget({ state, ask, request, mark, load, paint, stateOf });

  // ---------- Cycle de vie ----------
  let timer = null;
  const later = () => {
    if (!timer)
      timer = setTimeout(() => {
        timer = null;
        if (state.site) scan();
      }, 250);
  };
  const observer = new MutationObserver(later);
  const onVisible = () => {
    if (state.site && document.visibilityState === 'visible' && Date.now() - state.lastLoad > 30e3) {
      scan();
      reloadAll();
    }
  };
  const onStorage = (changes, area) => {
    if (
      area === 'sync' &&
      Object.keys(changes).some((k) => k.startsWith('site:') || ['language', 'showFollow', 'service'].includes(k))
    )
      start();
    else if (state.site && area === 'sync') {
      const mine = new RegExp(`^(?:al:)?map:${state.site.id}:`);
      for (const k of Object.keys(changes)) {
        const g = mine.test(k) && state.groups.get(k.replace(mine, ''));
        if (g) reload(g);
      }
    } else if (state.site && area === 'local') {
      const token = changes.token || changes['al:token'];
      if (!token || !!token.newValue === !!token.oldValue) return;
      state.blocker = null;
      reloadAll();
    }
  };

  function stop() {
    alive = false;
    state.site = null;
    observer.disconnect();
    document.removeEventListener('visibilitychange', onVisible);
    removeEventListener('popstate', later);
  }

  async function start() {
    if (!here()) return;
    await ask({ do: 'messages' }).then(globalThis.VuI18n.use, () => {});
    if (!here()) return;
    const all = await chrome.storage.sync.get(null);
    const next = Object.keys(all)
      .filter((k) => k.startsWith('site:'))
      .map((k) => all[k])
      .find((s) => s.enabled && C.hostMatches(s, location.hostname));
    observer.disconnect();
    state.href = '';
    state.groups.clear();
    links = new WeakMap();
    state.blocker = null;
    document.querySelectorAll('.vu-tick, .vu-follow').forEach((t) => t.remove());
    widget.close();
    widget.host?.remove();
    state.site = next || null;
    state.showFollow = all.showFollow !== false;
    if (!state.site) return;
    observer.observe(document.documentElement, { childList: true, subtree: true });
    scan();
  }

  document.addEventListener('visibilitychange', onVisible);
  addEventListener('popstate', later);
  chrome.storage.onChanged.addListener(onStorage);
  start();
})();
