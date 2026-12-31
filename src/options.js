const $ = (id) => document.getElementById(id);
const C = globalThis.VuCore;
const { tr } = globalThis.VuI18n;
const origins = (hosts) => hosts.map((h) => `*://*.${h}/*`);

async function ask(msg) {
  const r = await chrome.runtime.sendMessage(msg);
  if (!r?.ok) throw new Error(r?.error || tr('errNoAnswer'));
  return r.data;
}
function say(id, text, kind = '') {
  $(id).textContent = text;
  $(id).className = `note ${kind}`;
}
function el(tag, props, ...kids) {
  const e = Object.assign(document.createElement(tag), props);
  e.append(...kids.filter(Boolean));
  return e;
}
const readAll = async (prefix) => {
  const all = await chrome.storage.sync.get(null);
  return Object.entries(all).filter(([k]) => k.startsWith(prefix));
};

// ---------- Compte ----------
// Clés de stockage du service actif. Trakt garde les siennes, sans préfixe.
const isAniList = () => globalThis.VuI18n.service() === 'anilist';
const keys = () => {
  const p = isAniList() ? 'al:' : '';
  return { clientId: `${p}clientId`, map: `${p}map:` };
};

async function account() {
  let a;
  try {
    a = await ask({ do: 'account' });
  } catch (e) {
    a = { connected: false };
    say('accountMsg', e.message, 'err');
  }
  $('connected').hidden = !a.connected;
  $('setup').hidden = a.connected;
  $('redirect').textContent = a.redirect || '';
  $('ownApp').open = !a.hasDefaultClientId;
  $('who').textContent = a.user ? tr('connectedAs', a.user) : tr('connected');
  const own = await chrome.storage.sync.get(keys().clientId);
  if (!$('clientId').value) $('clientId').value = own[keys().clientId] || '';
  if (a.expired) say('accountMsg', tr('errSessionExpired'), 'warn');
}
const saveClient = () => chrome.storage.sync.set({ [keys().clientId]: $('clientId').value.trim() });
$('clientId').onchange = saveClient;
$('copy').onclick = async () => {
  await navigator.clipboard.writeText($('redirect').textContent);
  $('copy').textContent = tr('copied');
  setTimeout(() => {
    $('copy').textContent = tr('copy');
  }, 1500);
};

let polling = 0;
async function during(btn, fn) {
  btn.disabled = true;
  say('accountMsg', '');
  try {
    await saveClient();
    await fn();
  } catch (e) {
    say('accountMsg', e.message, 'err');
  }
  btn.disabled = false;
}
$('login').onclick = () =>
  during($('login'), async () => {
    polling++;
    $('deviceBox').hidden = true;
    await ask({ do: 'connect' });
    say('accountMsg', tr('connectedNow'), 'ok');
    await account();
  });
$('device').onclick = () =>
  during($('device'), async () => {
    const mine = ++polling;
    const d = await ask({ do: 'deviceStart' });
    const url = new URL(d.verification_url);
    if (url.protocol !== 'https:') throw new Error(tr('errBadActivation'));
    $('deviceUrl').href = url.href;
    $('deviceUrl').textContent = url.host + url.pathname;
    $('deviceCode').textContent = d.user_code;
    $('deviceBox').hidden = false;
    const end = Date.now() + d.expires_in * 1000;
    let wait = d.interval * 1000;
    try {
      while (mine === polling) {
        await new Promise((r) => setTimeout(r, wait));
        if (mine !== polling) return;
        if (Date.now() > end) throw new Error(tr('errCodeExpired'));
        const s = await ask({ do: 'devicePoll', code: d.device_code });
        if (s === 'slow') wait += 2000;
        if (s === 'ok') {
          say('accountMsg', tr('connectedNow'), 'ok');
          await account();
          break;
        }
      }
    } finally {
      if (mine === polling) $('deviceBox').hidden = true;
    }
  });
$('logout').onclick = async () => {
  await ask({ do: 'disconnect' });
  say('accountMsg', tr('disconnected'));
  account();
};

// ---------- Sites ----------
let editing = null;
async function sites() {
  const list = await readAll('site:');
  const rows = await Promise.all(
    list.map(async ([key, s]) => {
      const ok = await chrome.permissions.contains({ origins: origins(s.hosts) });
      const toggle = el('input', {
        type: 'checkbox',
        checked: s.enabled && ok,
        title: tr('enableSite', s.name),
        ariaLabel: tr('enableSite', s.name),
      });
      toggle.onchange = async () => {
        const want = toggle.checked;
        if (want && !ok && !(await chrome.permissions.request({ origins: origins(s.hosts) }))) {
          toggle.checked = false;
          return;
        }
        await chrome.storage.sync.set({ [key]: { ...s, enabled: want } });
      };
      const del = el('button', { type: 'button', textContent: tr('delete') });
      del.onclick = async () => {
        if (!confirm(tr('confirmDelete', s.name))) return;
        const linked = [
          ...(await readAll(`map:${s.id}:`)),
          ...(await readAll(`al:map:${s.id}:`)),
          ...(await readAll(`mute:${s.id}:`)),
        ].map(([k]) => k);
        await chrome.storage.sync.remove([key, ...linked]);
        chrome.permissions.remove({ origins: origins(s.hosts) }).catch(() => {});
      };
      return el(
        'div',
        { className: 'item' },
        toggle,
        el(
          'div',
          { className: 'grow' },
          el('strong', { textContent: s.name }),
          el('div', { className: 'dim', textContent: s.hosts.join(', ') + (ok ? '' : ` (${tr('permissionNeeded')})`) }),
        ),
        el('button', { type: 'button', textContent: tr('edit'), onclick: () => edit(s) }),
        del,
      );
    }),
  );
  $('sites').replaceChildren(
    ...(rows.length ? rows : [el('p', { className: 'item dim', textContent: tr('noSites') })]),
  );
}

function edit(site) {
  editing = site || null;
  $('edTitle').textContent = site ? tr('editSite', site.name) : tr('newSite');
  $('exSeries').value = '';
  $('exEpisode').value = '';
  $('name').value = site?.name || '';
  $('hosts').value = site?.hosts.join(', ') || '';
  $('pSeries').value = site?.seriesPattern || '';
  $('pEpisode').value = site?.episodePattern || '';
  $('anime').checked = site ? !!site.anime : true;
  $('editor').hidden = false;
  say('siteMsg', '');
  test();
  $('editor').scrollIntoView({ block: 'start' });
}
const form = () => ({
  hosts: [
    ...new Set(
      $('hosts')
        .value.split(/[,\s]+/)
        .map(C.cleanHost)
        .filter(Boolean),
    ),
  ],
  seriesPattern: $('pSeries').value.trim(),
  episodePattern: $('pEpisode').value.trim(),
});

// Montre en direct ce que les modèles comprennent des deux adresses d'exemple.
function test() {
  const f = form();
  const s = $('exSeries').value.trim(),
    e = $('exEpisode').value.trim();
  if (!s && !e) return say('test', tr('testHint'));
  const lines = [];
  let bad = false;
  const cs = s && C.classify(f, s),
    ce = e && C.classify(f, e);
  if (s) {
    if (cs?.type === 'series') lines.push(tr('testSeriesOk', cs.slug));
    else {
      bad = true;
      lines.push(tr('testSeriesBad'));
    }
  }
  if (e) {
    if (ce?.type === 'episode') {
      const guess = ce.season ?? C.splitTitle(C.stripLang(ce.slug).replace(/[-_]+/g, ' ')).season;
      lines.push(guess ? tr('testEpisodeSeasonOk', ce.slug, ce.ep, guess) : tr('testEpisodeOk', ce.slug, ce.ep));
    } else {
      bad = true;
      lines.push(tr('testEpisodeBad'));
    }
  }
  if (cs && ce && cs.key !== ce.key && cs.slug !== ce.slug) {
    bad = true;
    lines.push(tr('testMismatch'));
  }
  $('test').className = `note ${bad ? 'err' : 'ok'}`;
  $('test').replaceChildren(...lines.map((t) => el('div', { textContent: t })));
}
function detect() {
  const e = $('exEpisode').value.trim(),
    s = $('exSeries').value.trim();
  if (!e) return say('test', tr('errNeedEpisodeUrl'), 'err');
  try {
    const g = C.guessPatterns(s, e);
    $('pSeries').value = g.seriesPattern;
    $('pEpisode').value = g.episodePattern;
    const host = C.cleanHost(new URL(e).hostname);
    if (!form().hosts.some((h) => host === h || host.endsWith('.' + h)))
      $('hosts').value = [...form().hosts, host].join(', ');
    if (!$('name').value) $('name').value = host;
    test();
  } catch (err) {
    say('test', err.text ? tr(...err.text) : tr('errBadUrl'), 'err');
  }
}
$('detect').onclick = detect;
for (const id of ['exSeries', 'exEpisode'])
  $(id).addEventListener('input', () => {
    if (!$('pEpisode').value && $('exSeries').value && $('exEpisode').value) detect();
    else test();
  });
for (const id of ['hosts', 'pSeries', 'pEpisode']) $(id).addEventListener('input', test);
$('add').onclick = () => {
  edit(null);
  $('exSeries').focus();
};
$('cancel').onclick = () => {
  $('editor').hidden = true;
};
$('editor').onsubmit = async (ev) => {
  ev.preventDefault();
  const f = form();
  const problem = !f.hosts.length
    ? tr('errNoDomain')
    : f.hosts.some((h) => !/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(h))
      ? tr('errBadDomain')
      : C.validatePattern(f.seriesPattern, false)
        ? tr('errSeriesPattern', tr(...C.validatePattern(f.seriesPattern, false)))
        : C.validatePattern(f.episodePattern, true)
          ? tr('errEpisodePattern', tr(...C.validatePattern(f.episodePattern, true)))
          : null;
  if (problem) return say('test', problem, 'err');
  // Doit être demandé tout de suite après le clic, sinon Chrome refuse d'afficher la question.
  const granted = await chrome.permissions.request({ origins: origins(f.hosts) }).catch(() => false);
  const id = editing?.id || `${f.hosts[0].replace(/\W+/g, '-')}-${Date.now().toString(36)}`;
  await chrome.storage.sync.set({
    ['site:' + id]: {
      id,
      name: $('name').value.trim() || f.hosts[0],
      ...f,
      anime: $('anime').checked,
      enabled: editing ? editing.enabled : true,
    },
  });
  $('editor').hidden = true;
  say('siteMsg', granted ? tr('siteSaved') : tr('siteSavedInactive'), granted ? 'ok' : 'warn');
};

// ---------- Associations ----------
async function maps() {
  const [list, siteList] = await Promise.all([readAll(keys().map), readAll('site:')]);
  const names = Object.fromEntries(siteList.map(([, s]) => [s.id, s.name]));
  $('maps').replaceChildren(
    ...(list.length
      ? list.map(([k, m]) => {
          const [siteId, ...rest] = k.slice(keys().map.length).split(':');
          const place =
            m.season === 'abs'
              ? tr('absolute')
              : isAniList()
                ? tr('mapEntry', m.first)
                : m.first > 1
                  ? tr('mapSeasonFrom', m.season, m.first)
                  : tr('mapSeason', m.season);
          return el(
            'div',
            { className: 'item' },
            el(
              'div',
              { className: 'grow' },
              el('strong', { textContent: m.show.title }),
              el('div', { className: 'dim', textContent: `${names[siteId] || siteId} · ${rest.join(':')} · ${place}` }),
            ),
            el('button', { type: 'button', textContent: tr('forget'), onclick: () => chrome.storage.sync.remove(k) }),
          );
        })
      : [
          el('p', {
            className: 'item dim',
            textContent: tr('noMaps'),
          }),
        ]),
  );
}

// ---------- Sauvegarde ----------
$('export').onclick = async () => {
  const all = await chrome.storage.sync.get(null);
  const url = URL.createObjectURL(
    new Blob([JSON.stringify({ app: 'vu-pour-trakt', version: 1, data: all }, null, 2)], { type: 'application/json' }),
  );
  el('a', { href: url, download: 'vu-pour-trakt.json' }).click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
};
$('import').onclick = () => $('file').click();
$('file').onchange = async () => {
  const file = $('file').files[0];
  $('file').value = '';
  if (!file) return;
  try {
    const { app, data } = JSON.parse(await file.text());
    if (app !== 'vu-pour-trakt' || !data) throw new Error();
    const okSite = (s) =>
      s &&
      s.id &&
      s.name &&
      Array.isArray(s.hosts) &&
      s.hosts.every((h) => typeof h === 'string') &&
      !C.validatePattern(s.seriesPattern) &&
      !C.validatePattern(s.episodePattern, true);
    const okMap = (m) =>
      m &&
      m.show &&
      (m.show.trakt || m.show.id) &&
      (m.season === 'abs' || Number.isInteger(m.season)) &&
      Number.isInteger(m.first);
    const clean = Object.fromEntries(
      Object.entries(data).filter(
        ([k, v]) =>
          (k.startsWith('site:') && okSite(v)) ||
          (/^(al:)?map:/.test(k) && okMap(v)) ||
          (k.startsWith('mute:') && v === true) ||
          (k === 'showFollow' && typeof v === 'boolean') ||
          (k === 'service' && ['trakt', 'anilist'].includes(v)) ||
          (['clientId', 'al:clientId'].includes(k) && typeof v === 'string'),
      ),
    );
    await chrome.storage.sync.set(clean);
    if (clean[keys().clientId]) $('clientId').value = clean[keys().clientId];
    say('saveMsg', tr('importDone'), 'ok');
  } catch {
    say('saveMsg', tr('errNotBackup'), 'err');
  }
};
$('purge').onclick = async () => {
  await ask({ do: 'clearAuto' });
  say('saveMsg', tr('cacheCleared'), 'ok');
};

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'sync' && (changes.language || changes.service)) location.reload();
  else if (area === 'sync') {
    sites();
    maps();
  }
});
chrome.permissions.onAdded.addListener(sites);
chrome.permissions.onRemoved.addListener(sites);

async function languages() {
  const { language } = await chrome.storage.sync.get('language');
  const list = await globalThis.VuI18n.available();
  $('language').replaceChildren(
    el('option', { value: '', textContent: tr('languageAuto') }),
    ...list.map((l) => el('option', { value: l.code, textContent: l.name })),
  );
  $('language').value = list.some((l) => l.code === language) ? language : '';
}
$('showFollow').onchange = () => chrome.storage.sync.set({ showFollow: $('showFollow').checked });
$('language').onchange = () => chrome.storage.sync.set({ language: $('language').value });

async function init() {
  await globalThis.VuI18n.load();
  globalThis.VuI18n.apply();
  document.title = `${tr('settings')} · ${tr('appName')}`;
  languages();
  $('showFollow').checked = (await chrome.storage.sync.get('showFollow')).showFollow !== false;
  const service = globalThis.VuI18n.service();
  for (const e of document.querySelectorAll('[data-service]')) e.hidden = e.dataset.service !== service;
  for (const r of document.querySelectorAll('[name=service]')) {
    r.checked = r.value === service;
    r.onchange = () => chrome.storage.sync.set({ service: r.value });
  }
  account();
  sites().then(() => {
    const add = new URLSearchParams(location.hash.slice(1)).get('add');
    if (!add) return;
    edit(null);
    const h = C.cleanHost(new URL(add).hostname);
    $('hosts').value = h;
    $('name').value = h;
    // Une page épisode contient en général un numéro isolé ; sinon c'est une page série.
    const looksEpisode =
      /[-_/=](?:e|ep|episode)?[-_]?\d+(?:[-_/][a-z]*)?\/?$/i.test(new URL(add).pathname) &&
      new URL(add).pathname.split('/').filter(Boolean).length > 2;
    $(looksEpisode ? 'exEpisode' : 'exSeries').value = add;
    test();
  });
  maps();
}
init();
