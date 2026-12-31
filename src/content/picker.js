// Panneau « Associer à une série Trakt » : recherche, saison, premier épisode.
(() => {
  const C = globalThis.VuCore;
  const { tr } = globalThis.VuI18n;
  const { h } = globalThis.VuDom;

  // p : choix en cours ; onSave(message) enregistre l'association.
  globalThis.buildPicker = (p, { ask, closeButton, onSave }) => {
    const results = h('div', { class: 'list', 'aria-live': 'polite' });
    const setup = h('div', { style: 'display:flex;flex-direction:column;gap:12px' });
    const input = h('input', {
      type: 'search',
      value: p.query,
      placeholder: tr('searchPlaceholder'),
      'aria-label': tr('searchPlaceholder'),
    });
    const fail = (e) => results.replaceChildren(h('p', { class: 'err' }, e.message));
    let n = 0;
    const search = async () => {
      const mine = ++n;
      if (!input.value.trim()) return;
      setup.replaceChildren();
      results.replaceChildren(h('p', { class: 'dim' }, tr('searching')));
      try {
        const list = await ask({ do: 'search', query: input.value });
        if (mine !== n) return;
        results.replaceChildren(
          ...(list.length
            ? list.map((s) =>
                h(
                  'button',
                  {
                    onclick: () => {
                      n++;
                      choose(s, true);
                    },
                  },
                  `${s.title}${s.year || s.format ? ` (${[s.year, s.format].filter(Boolean).join(', ')})` : ''}`,
                ),
              )
            : [h('p', { class: 'dim' }, tr('noResult'))]),
        );
      } catch (e) {
        if (mine === n) fail(e);
      }
    };
    const choose = async (show, fresh) => {
      results.replaceChildren(h('p', { class: 'dim' }, tr('loadingSeasons')));
      let struct, single;
      try {
        ({ seasons: struct, single } = await ask({ do: 'structure', show }));
      } catch (e) {
        fail(e);
        return;
      }
      const { anime, format, ...info } = show;
      const place = single
        ? fresh
          ? null
          : p
        : fresh || p.season === null
          ? C.placeSeason(struct, p.guess, p.part)
          : p;
      const seasons = struct.filter((s) => s.n > 0).concat(struct.filter((s) => s.n === 0));
      if (!seasons.length) {
        results.replaceChildren(h('p', { class: 'err' }, tr('noEpisodes')));
        return;
      }
      results.replaceChildren(h('strong', {}, `${show.title}${show.year ? ` (${show.year})` : ''}`));
      const sel = h(
        'select',
        {},
        seasons.map((s) =>
          h('option', { value: s.n }, s.n === 0 ? tr('specials', s.eps.length) : tr('season', s.n, s.eps.length)),
        ),
        h('option', { value: 'abs' }, tr('absolute')),
      );
      const first = h('input', { type: 'number', min: '1', value: 1 });
      const firstLabel = h('label', { title: single ? null : tr('firstHint') }, tr('firstEpisode'), first);
      const preview = h('p', { class: 'dim', 'aria-live': 'polite' });
      const mapping = () => ({
        season: sel.value === 'abs' ? 'abs' : +sel.value,
        first: Math.max(1, parseInt(first.value, 10) || 1),
        mode: 'manual',
      });
      const show1 = () => {
        const m = mapping();
        firstLabel.style.visibility = m.season === 'abs' ? 'hidden' : 'visible';
        const ep = p.ep || 1;
        const e = (single ? C.resolveChain : C.resolve)(m, struct, ep);
        preview.textContent = e?.entry
          ? tr('previewEntry', ep, e.entry, e.e)
          : e
            ? tr('preview', ep, e.s, e.e) + (e.title ? ` · ${e.title}` : '')
            : tr('previewMissing', ep);
      };
      if (place) {
        sel.value = String(place.season);
        first.value = place.first || 1;
      }
      if (sel.selectedIndex < 0) sel.selectedIndex = 0;
      sel.addEventListener('change', () => {
        const s = struct.find((x) => String(x.n) === sel.value);
        if (s) first.value = s.eps[0].n;
        show1();
      });
      first.addEventListener('input', show1);
      show1();
      setup.replaceChildren(
        h('div', { class: 'two' }, !single && h('label', {}, tr('seasonOnService'), sel), firstLabel),
        preview,
        h(
          'div',
          { class: 'row' },
          h(
            'button',
            { class: 'b main', onclick: () => onSave({ do: 'setMapping', show: info, ...mapping() }) },
            tr('save'),
          ),
        ),
      );
    };
    let timer;
    input.addEventListener('input', () => {
      clearTimeout(timer);
      timer = setTimeout(search, 450);
    });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        clearTimeout(timer);
        search();
      }
    });
    if (p.show) choose(p.show, false);
    else search();
    return h(
      'div',
      { class: 'panel pick' },
      h('div', { class: 'head' }, h('span', { class: 'title' }, tr('pickerTitle')), closeButton),
      h('p', { class: 'dim' }, tr('onSite', p.g.hint || p.g.slug)),
      input,
      results,
      setup,
    );
  };
})();
