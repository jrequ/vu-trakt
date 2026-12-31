// Bouton flottant en bas à droite et son panneau de détails.
(() => {
  const C = globalThis.VuCore;
  const { tr } = globalThis.VuI18n;
  const { h, icon, CHECK, CROSS, HELP, DOTS } = globalThis.VuDom;

  globalThis.createWidget = ({ state, ask, request, mark, load, paint, stateOf }) => {
    const reload = (g) => load(g, true);
    const widget = {
      host: null,
      root: null,
      view: null,
      group: null,
      ep: null,
      message: null,
      pick: null,

      mount() {
        if (this.host?.isConnected) return;
        this.host ||= document.createElement('vu-widget');
        if (!this.root) {
          const shadow = this.host.attachShadow({ mode: 'open' });
          this.root = h('div', { class: 'root' });
          shadow.append(h('style', {}, globalThis.VuWidgetCss), this.root);
          // Les raccourcis clavier du lecteur vidéo ne doivent pas réagir quand on tape une recherche.
          for (const t of ['keydown', 'keyup', 'keypress']) {
            this.root.addEventListener(t, (e) => {
              e.stopPropagation();
              if (t === 'keydown' && e.key === 'Escape') {
                this.close();
                this.render();
              }
            });
          }
        }
        document.documentElement.append(this.host);
      },
      open(group, ep) {
        this.view = 'info';
        this.group = group;
        this.ep = ep;
        this.message = null;
        this.render();
      },
      close() {
        this.view = null;
        this.group = null;
        this.pick = null;
        this.message = null;
      },

      render() {
        const main = state.page && state.groups.get(state.page.key);
        if (!main && !this.view && !this.message && !(state.blocker && state.groups.size)) {
          this.host?.remove();
          return;
        }
        this.mount();
        this.root.lang = globalThis.VuI18n.lang();
        this.root.dir = globalThis.VuI18n.direction();
        // Ne pas redessiner sous les doigts de la personne qui remplit le sélecteur.
        if (this.view === 'pick' && this.root.querySelector('.panel.pick')) return;
        const kids = [];
        if (this.view === 'info' && this.group) kids.push(this.info(this.group, this.ep));
        else if (this.view === 'confirm') kids.push(this.confirm());
        else if (this.view === 'pick')
          kids.push(
            globalThis.buildPicker(this.pick, {
              ask,
              closeButton: this.x(),
              onSave: (msg) => this.save(this.pick.g, msg),
            }),
          );
        else if (this.message)
          kids.push(
            h(
              'div',
              { class: 'panel', role: 'alert' },
              h('div', { class: 'head' }, h('p', {}, this.message), this.x()),
            ),
          );
        if (state.blocker)
          kids.push(
            this.pill(
              h(
                'button',
                { onclick: () => ask({ do: 'openOptions' }), title: state.blocker.message },
                icon(HELP),
                state.blocker.code === 'locked' ? tr('accountLocked') : tr('connectService'),
              ),
            ),
          );
        else if (main) kids.push(this.mainPill(main));
        const focus = this.root.getRootNode().activeElement?.dataset?.f;
        this.root.replaceChildren(...kids);
        if (focus) this.root.querySelector(`[data-f="${focus}"]`)?.focus();
      },

      x() {
        return h(
          'button',
          {
            class: 'x',
            'aria-label': tr('close'),
            onclick: () => {
              this.close();
              this.render();
            },
          },
          icon(CROSS),
        );
      },
      pill(...kids) {
        return h('div', { class: 'pill' }, ...kids);
      },

      mainPill(g) {
        const toggle = () => {
          if (this.view) this.close();
          else this.open(g, state.page.ep);
          this.render();
        };
        const more = h(
          'button',
          {
            class: 'more',
            'data-f': 'more',
            'aria-label': tr('details'),
            'aria-expanded': String(!!this.view),
            title: tr('details'),
            onclick: toggle,
          },
          icon(DOTS),
        );
        if (g.error && !g.data)
          return this.pill(
            h(
              'button',
              {
                title: g.error.message,
                onclick: () => {
                  reload(g);
                  this.render();
                },
                disabled: g.loading,
              },
              icon(HELP),
              tr('retry'),
            ),
            more,
          );
        if (!g.data) return this.pill(h('button', { disabled: true }, tr('loading')));
        const assoc = () =>
          h(
            'button',
            {
              onclick: () => {
                if (!this.view) toggle();
              },
            },
            icon(HELP),
            g.data.mapping ? tr('confirmShow') : tr('matchShow'),
          );
        if (!g.data.mapping) return this.pill(assoc(), more);

        if (state.page.type === 'episode') {
          const s = stateOf(g, state.page.ep);
          if (s === 'busy') return this.pill(h('button', { disabled: true }, tr('saving')), more);
          if (s === 'seen')
            return this.pill(
              h(
                'button',
                { class: 'seen', 'data-f': 'main', onclick: toggle },
                icon(CHECK),
                tr('episodeSeen', state.page.ep),
              ),
              more,
            );
          if (s === 'unsure') return this.pill(assoc(), more);
          if (s === 'unknown')
            return this.pill(h('button', { onclick: toggle }, icon(HELP), tr('episodeUnknown', state.page.ep)), more);
          return this.pill(
            h(
              'button',
              { 'data-f': 'main', onclick: () => mark(g, [state.page.ep], true) },
              icon(CHECK),
              tr('markEpisode', state.page.ep),
            ),
            more,
          );
        }

        if (!g.data.mapping.sure) return this.pill(assoc(), more);
        const eps = [...g.eps].sort((a, b) => a - b);
        if (!eps.length) return this.pill(h('button', { onclick: toggle }, tr('details')), more);
        const seen = eps.filter((e) => g.data.eps[e]?.seen);
        const last = seen.length ? seen[seen.length - 1] : -1;
        const next = eps.find((e) => e > last && !g.data.eps[e]?.seen);
        const link = next !== undefined && [...g.ticks].find((t) => t.vuEp === next && t.isConnected)?.closest('a');
        return this.pill(
          h(
            'button',
            { class: seen.length === eps.length ? 'seen' : '', onclick: toggle },
            icon(CHECK),
            tr('progress', seen.length, eps.length),
          ),
          link && h('a', { class: 'more', href: link.href }, tr('watchNext', next)),
          more,
        );
      },

      info(g, ep) {
        const m = g.data?.mapping;
        const change = (label, cls = 'b') => h('button', { class: cls, onclick: () => this.startPick(g, ep) }, label);
        const err =
          (this.message || g.error) && h('p', { class: 'err', role: 'alert' }, this.message || g.error.message);
        if (!m) {
          return h(
            'div',
            { class: 'panel' },
            h('div', { class: 'head' }, h('span', { class: 'title' }, g.hint || g.slug), this.x()),
            err || h('p', { class: 'dim' }, tr('noMatch')),
            h('div', { class: 'row' }, change(tr('findShow'), 'b main')),
          );
        }
        const e = ep !== null && ep !== undefined ? g.data.eps[ep] : null;
        const busy = !!g.pending?.size;
        const date =
          e?.at &&
          new Date(e.at).toLocaleDateString(globalThis.VuI18n.lang(), {
            day: 'numeric',
            month: 'long',
            year: 'numeric',
          });
        const list = [...g.eps].sort((a, b) => a - b);
        const upTo = ep ?? list[list.length - 1];
        const before = upTo ? Array.from({ length: upTo }, (_, i) => i + 1) : [];
        const unseenKnown = list.filter((n) => n <= upTo && g.data.eps[n] && !g.data.eps[n].seen);
        return h(
          'div',
          { class: 'panel' },
          h(
            'div',
            { class: 'head' },
            h(
              'a',
              { class: 'title', href: g.data.link, target: '_blank', rel: 'noopener' },
              m.show.title + (m.show.year ? ` (${m.show.year})` : ''),
            ),
            this.x(),
          ),
          ep !== null && ep !== undefined
            ? h(
                'p',
                { class: 'dim' },
                e?.entry
                  ? tr('onServiceEntry', e.entry, e.e)
                  : e
                    ? tr('onService', e.s, e.e) + (e.title ? ` · ${e.title}` : '')
                    : tr('episodeNotMapped', ep),
              )
            : h(
                'p',
                { class: 'dim' },
                m.season === 'abs'
                  ? tr('absolute')
                  : g.data.single
                    ? tr('mappingInfoEntry', m.first)
                    : tr('mappingInfo', m.season, m.first),
              ),
          e?.seen && h('p', {}, date ? tr('watchedOn', date) : tr('watched')),
          err,
          !m.sure && h('div', { class: 'warn' }, tr('checkMatch')),
          h(
            'div',
            { class: 'row' },
            !m.sure && h('button', { class: 'b main', onclick: () => this.save(g, { do: 'confirm' }) }, tr('yes')),
            m.sure &&
              e &&
              !e.seen &&
              h('button', { class: 'b main', disabled: busy, onclick: () => mark(g, [ep], true) }, tr('markSeen')),
            m.sure &&
              before.length > 1 &&
              unseenKnown.length > 0 &&
              h('button', { class: 'b', disabled: busy, onclick: () => mark(g, before, true) }, tr('markRange', upTo)),
            m.sure &&
              e?.seen &&
              h('button', { class: 'b', disabled: busy, onclick: () => mark(g, [ep], false) }, tr('removeSeen')),
            m.sure &&
              (g.data.follow || g.data.muted) &&
              h(
                'button',
                { class: 'b', onclick: () => this.save(g, { do: 'mute', muted: !g.data.muted }) },
                g.data.muted ? tr('followAgain') : tr('unfollow'),
              ),
            change(m.sure ? tr('changeShow') : tr('fix')),
          ),
        );
      },

      // Le service demande une confirmation : l'action toucherait d'autres épisodes que celui cliqué.
      askConfirm(group, eps, seen, text) {
        this.view = 'confirm';
        this.group = group;
        this.pending = { eps, seen, text };
      },
      confirm() {
        const { eps, seen, text } = this.pending;
        const g = this.group;
        const close = () => {
          this.close();
          this.render();
        };
        const go = () => {
          this.close();
          mark(g, eps, seen, true);
        };
        return h(
          'div',
          { class: 'panel', role: 'alertdialog' },
          h('div', { class: 'head' }, h('span', { class: 'title' }, g.data?.mapping?.show.title || g.slug), this.x()),
          h('p', {}, text),
          h(
            'div',
            { class: 'row' },
            h('button', { class: 'b main', onclick: go }, tr('confirm')),
            h('button', { class: 'b', onclick: close }, tr('cancel')),
          ),
        );
      },

      async save(g, msg) {
        try {
          await ask(request(g, msg));
          this.view = 'info';
          this.pick = null;
          this.message = null;
          g.data = null;
          g.loading = false;
          this.root.replaceChildren();
          paint(g);
          await reload(g);
        } catch (e) {
          this.message = e.message;
          this.view = 'info';
          this.render();
        }
      },

      startPick(g, ep) {
        const m = g.data?.mapping;
        const t = C.splitTitle(g.hint || C.stripLang(g.slug).replace(/[-_]+/g, ' '));
        this.pick = {
          g,
          ep,
          show: m ? m.show : null,
          season: m ? m.season : null,
          first: m ? m.first : 1,
          query: t.base,
          guess: g.season || t.season || 1,
          part: t.part,
        };
        this.group = g;
        this.view = 'pick';
        this.message = null;
        this.root.replaceChildren();
        this.render();
        this.root.querySelector('input')?.select();
      },
    };
    return widget;
  };
})();
