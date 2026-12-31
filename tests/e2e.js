const { chromium } = require('playwright');
const http = require('http'),
  fs = require('fs'),
  a = require('assert'),
  cr = require('crypto');
const path = require('path'),
  SRC = path.join(__dirname, '../src'),
  EX = path.join(__dirname, '../examples/example-site.json');
// Copie de l'extension qui parle à un faux serveur Trakt local.
const X = fs.mkdtempSync(path.join(require('os').tmpdir(), 'vu-'));
fs.cpSync(SRC, X, { recursive: true });
const P = 'http://127.0.0.1:9911';
let f = X + '/services/trakt-api.js';
fs.writeFileSync(
  f,
  fs.readFileSync(f, 'utf8').replace("'https://api.trakt.tv'", `'${P}'`).replace("'https://auth.trakt.tv'", `'${P}'`),
);
f = X + '/manifest.json';
let mf = JSON.parse(fs.readFileSync(f));
mf.host_permissions.push('http://127.0.0.1/*', '*://*.example.com/*');
fs.writeFileSync(f, JSON.stringify(mf));
// Une langue ajoutée par simple dépôt d'un fichier, traduite en partie.
fs.mkdirSync(X + '/_locales/xx');
fs.writeFileSync(
  X + '/_locales/xx/messages.json',
  JSON.stringify({
    languageCode: { message: 'xx' },
    languageName: { message: 'Test' },
    sitesTitle: { message: 'Xsites' },
  }),
);
// ---- faux Trakt
const D = 864e5,
  b = Date.UTC(2023, 9, 7);
const eps = (n, st, first = 1) =>
  Array.from({ length: n }, (_, i) => ({
    number: first + i,
    title: 'Titre ' + (first + i),
    first_aired: new Date(st + i * 7 * D).toISOString(),
  }));
const shows = [
  {
    id: 1,
    slug: 'a-returner-s-magic',
    title: "A Returner's Magic Should Be Special",
    year: 2023,
    s: [{ number: 1, episodes: [...eps(12, b), ...eps(12, b + 1090 * D, 13)] }],
  },
  { id: 2, slug: 'psyren', title: 'PSYREN', year: 2026, s: [{ number: 1, episodes: eps(12, b) }] },
  {
    id: 3,
    slug: 'mob-psycho-100',
    title: 'Mob Psycho 100',
    year: 2016,
    s: [
      { number: 1, episodes: eps(12, b) },
      { number: 2, episodes: eps(13, b + 900 * D) },
    ],
  },
  { id: 4, slug: 'live', title: 'Star Detective Precure!', year: 2026, s: [{ number: 1, episodes: eps(50, b) }] },
];
const seen = { 2: new Set(['1:1', '1:2', '1:9']) };
let stamp = 1,
  reqs = [],
  refreshCount = 0,
  valid = new Set(),
  challenge;
const srv = http
  .createServer((q, r) => {
    let B = '';
    q.on('data', (d) => (B += d)).on('end', () => {
      const u = new URL(q.url, P),
        p = u.pathname,
        j = B ? JSON.parse(B) : null;
      reqs.push([q.method, p, u.search, j]);
      const J = (o, s = 200) => {
        r.writeHead(s, { 'content-type': 'application/json' });
        r.end(JSON.stringify(o));
      };
      const tok = () => {
        const t = 't' + Math.random();
        valid.add(t);
        return { access_token: t, refresh_token: 'r' + t, expires_in: 604800, created_at: 1 };
      };
      if (p == '/oauth/authorize') {
        challenge = u.searchParams.get('code_challenge');
        r.writeHead(302, {
          location: u.searchParams.get('redirect_uri') + '?code=abc&state=' + u.searchParams.get('state'),
        });
        return r.end();
      }
      if (p == '/oauth/device/code')
        return J({
          device_code: 'd',
          user_code: 'AB12CD34',
          verification_url: 'https://auth.trakt.tv/activate',
          expires_in: 600,
          interval: 1,
        });
      if (p == '/oauth/device/token') {
        srv.n = (srv.n || 0) + 1;
        return srv.n < 2 ? (r.writeHead(400), r.end()) : J(tok());
      }
      if (p == '/oauth/revoke') return J({});
      if (p == '/oauth/token') {
        if (j.grant_type == 'refresh_token') {
          refreshCount++;
          if (!valid.has('R' + j.refresh_token) && srv.used?.has(j.refresh_token))
            return J({ error: 'invalid_grant' }, 400);
          (srv.used ||= new Set()).add(j.refresh_token);
          return J(tok());
        }
        a.equal(cr.createHash('sha256').update(j.code_verifier).digest('base64url'), challenge);
        return J(tok());
      }
      const au = (q.headers.authorization || '').slice(7);
      if (!valid.has(au)) return J({}, 401);
      a.equal(q.headers['trakt-api-key'], 'CID');
      if (p == '/users/settings') return J({ user: { username: 'demo' } });
      if (p == '/sync/last_activities') return J({ episodes: { watched_at: new Date(stamp * 1000).toISOString() } });
      if (p == '/search/show') {
        const t = u.searchParams.get('query').toLowerCase().replace(/'/g, '').split(' ');
        return J(
          shows
            .map((s) => ({
              s,
              n: t.filter((w) => s.title.toLowerCase().replace(/['!]/g, '').split(' ').includes(w)).length,
            }))
            .filter((x) => x.n)
            .sort((x, y) => y.n - x.n)
            .map((x) => ({
              type: 'show',
              score: 1,
              show: { title: x.s.title, year: x.s.year, ids: { trakt: x.s.id, slug: x.s.slug }, genres: ['anime'] },
            })),
        );
      }
      let m = p.match(/^\/shows\/(\d+)\/(.*)$/);
      if (m) {
        const s = shows.find((s) => s.id == m[1]);
        if (m[2] == 'aliases') return J([]);
        if (m[2] == 'seasons') return J(s.s);
        if (m[2] == 'progress/watched')
          return J({
            seasons: s.s.map((x) => ({
              number: x.number,
              episodes: x.episodes.map((e) => ({
                number: e.number,
                completed: !!seen[s.id]?.has(x.number + ':' + e.number),
                last_watched_at: seen[s.id]?.has(x.number + ':' + e.number) ? '2026-12-16T20:00:00Z' : null,
              })),
            })),
          });
      }
      if (p.startsWith('/sync/history')) {
        const add = p == '/sync/history';
        let n = 0;
        for (const s of j.shows)
          for (const z of s.seasons)
            for (const e of z.episodes) {
              (seen[s.ids.trakt] ||= new Set())[add ? 'add' : 'delete'](z.number + ':' + e.number);
              n++;
            }
        stamp++;
        return J(add ? { added: { episodes: n }, not_found: {} } : { deleted: { episodes: n }, not_found: {} });
      }
      J({}, 404);
    });
  })
  .listen(9911);
// ---- fausses pages du site (structure d'après les captures)
const O = 'https://example.com',
  css =
    '<style>body{font:14px Arial;margin:40px;color:#222}a{color:inherit;text-decoration:none}.g{display:grid;grid-template-columns:1fr 1fr;gap:30px;max-width:760px}.c{border-bottom:1px solid #ddd;padding:14px 0;display:flex;gap:18px}.t{width:90px;height:120px;background:#667}.ch a{display:inline-block;background:#e8e8ea;border-radius:12px;padding:6px 10px;margin:6px 20px 0 0;font-weight:700;font-size:11px}li{list-style:none;border-bottom:1px solid #ddd;padding:16px 0;display:flex;justify-content:space-between}ul{padding:0;max-width:760px}</style>';
const E = (s, n, l = 'vostfr') => `${O}/anime/${s}/${s.replace(/-vf$/, '')}-${String(n).padStart(2, '0')}-${l}/`;
const card = (t, s, ns, l) =>
  `<div class=c><a href="${O}/anime/${s}/"><div class=t></div></a><div><h3><a href="${O}/anime/${s}/">${t}</a></h3>${ns.map((n) => `<div class=ch><a href="${E(s, n, l)}"> ${String(n).padStart(2, '0')} </a>December 21, 2026</div>`).join('')}</div></div>`;
const RS = 'a-returners-magic-should-be-special-2';
const pages = {
  '/':
    '<div class=g>' +
    card('PSYREN', 'psyren', [10, 9]) +
    card('PSYREN (VF)', 'psyren-vf', [7, 6], 'vf') +
    card('Star Detective Precure!', 'star-detective-precure', [47, 46]) +
    card("A Returner's Magic Should Be Special 2", RS, [12, 11]) +
    card('Mob Psycho 100', 'mob-psycho-100', [3, 2]) +
    card('Inconnu Zzz', 'inconnu-zzz', [5, 4]) +
    '</div>',
  [`/anime/${RS}/`]: `<h1>A Returner's Magic Should Be Special 2</h1><a href="${E(RS, 1)}">Premier EP</a> <a href="${E(RS, 12)}">Dernier EP</a><ul id=l></ul><script>setTimeout(()=>{l.innerHTML=${JSON.stringify([12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1].map((n) => `<li><a href="${E(RS, n)}">A Returner's Magic Should Be Special 2 - ${n} VOSTFR - ${n}</a><i>December ${n}, 2026</i></li>`).join(''))}},400)</script>`,
};
const html = (u) => {
  const p = new URL(u).pathname;
  return (
    `<!doctype html><meta charset=utf-8>${css}` +
    (pages[p] ||
      `<h1>Lecture</h1><a href="${p.split('/').slice(0, 3).join('/')}/">Retour</a><div style="background:#111;height:420px;max-width:760px"></div>`)
  );
};
(async () => {
  const ctx = await chromium.launchPersistentContext('', {
    channel: 'chromium',
    executablePath: process.env.CHROMIUM_PATH || undefined,
    headless: true,
    viewport: { width: 900, height: 760 },
    locale: 'en-US',
    args: ['--lang=en-US', `--disable-extensions-except=${X}`, `--load-extension=${X}`],
  });
  await ctx.route('https://example.com/**', (r) =>
    r.fulfill({ contentType: 'text/html', body: html(r.request().url()) }),
  );
  await ctx.route('https://autre.tv/**', (r) => r.fulfill({ contentType: 'text/html', body: html(r.request().url()) }));
  const sw = ctx.serviceWorkers()[0] || (await ctx.waitForEvent('serviceworker'));
  const id = sw.url().split('/')[2];
  a.equal(id, 'hollppehibjfljplijdfbgbpijhfhajo');
  const log = [];
  const page = await ctx.newPage();
  page.on('pageerror', (e) => log.push('page ' + e));
  sw.on('console', (m) => log.push('sw ' + m.text()));

  const pill = () => page.locator('vu-widget .pill');
  const tick = (s, n) => page.locator(`a[href="${E(s, n, s.endsWith('-vf') ? 'vf' : 'vostfr')}"] .vu-tick`);
  const st = async (l, v) => {
    for (let i = 0; i < 60; i++) {
      if ((await l.getAttribute('data-s')) == v) return;
      await page.waitForTimeout(100);
    }
    a.equal(await l.getAttribute('data-s'), v);
  };
  // le fichier d'exemple s'importe tel quel
  const op = await ctx.newPage();
  op.on('pageerror', (e) => log.push('opt ' + e));
  await op.goto(`chrome-extension://${id}/options.html`);
  await op.getByText('No sites yet').waitFor();
  await op.setInputFiles('#file', EX);
  await op.getByText('Import complete').waitFor();
  await op.locator('#sites').getByText('example.com').waitFor();
  console.log('ok import exemple');
  // non connecté
  await page.goto(O + '/');
  await pill().getByText('Connect Trakt').waitFor();
  console.log('ok non connecte');
  // réglages + PKCE

  console.log('redirect', await op.textContent('#redirect'));
  await op.click('#login');
  await op.getByText('Paste your Trakt Client ID').waitFor();
  await op.fill('#clientId', 'CID');
  await op.click('#login');
  await op.getByText('Connected to Trakt as demo', { exact: false }).waitFor({ timeout: 15000 });
  console.log('ok PKCE');
  // accueil : se met a jour tout seul
  await page.bringToFront();
  await st(tick('psyren', 9), 'seen');
  await st(tick('psyren', 10), 'unseen');
  await st(tick('psyren-vf', 7), 'unseen');
  await st(tick('star-detective-precure', 47), 'unseen');
  await st(tick(RS, 12), 'unsure');
  await st(tick('mob-psycho-100', 3), 'unseen');
  await st(tick('inconnu-zzz', 5), 'unknown');
  console.log('ok accueil, requetes:', reqs.length);
  // langue absente de l'adresse : même série, donc même état que la VF
  const bare = page.locator(`a[href="${O}/anime/psyren/psyren-09/"] .vu-tick`);
  await page.evaluate((href) => {
    const link = document.createElement('a');
    link.href = href;
    link.textContent = '09';
    document.body.prepend(link);
  }, `${O}/anime/psyren/psyren-09/`);
  await st(bare, 'seen');
  console.log('ok sans langue');
  // marqueur des séries suivies
  const follow = (s) => page.locator(`h3 a[href="${O}/anime/${s}/"] .vu-follow`);
  await st(follow('psyren'), 'behind');
  await st(follow('psyren-vf'), 'behind');
  await st(follow('mob-psycho-100'), 'none');
  await st(follow(RS), 'none');
  a.equal(await page.locator('.vu-follow').count(), 6); // un par titre, aucun sur les vignettes
  if (process.env.SHOTS) await page.screenshot({ path: process.env.SHOTS + '/follow.png' });
  seen[2].add('1:12');
  stamp++;
  await sw.evaluate(() => chrome.storage.local.remove(['activity']));
  await page.reload();
  await st(follow('psyren'), 'current');
  if (process.env.SHOTS) await page.screenshot({ path: process.env.SHOTS + '/follow2.png' });
  seen[2].delete('1:12');
  stamp++;
  await sw.evaluate(() => chrome.storage.local.remove(['activity']));
  await page.reload();
  await st(follow('psyren'), 'behind');
  // cocher un épisode suffit pour suivre une série
  await tick('mob-psycho-100', 2).click();
  await st(follow('mob-psycho-100'), 'behind');
  await tick('mob-psycho-100', 2).click();
  await tick('mob-psycho-100', 2).click();
  await st(follow('mob-psycho-100'), 'none');
  // masquer une série abandonnée, puis tout le marqueur
  await page.goto(`${O}/anime/psyren/`);
  await pill().locator('.more').last().click();
  await page.locator('vu-widget').getByText('Hide the marker').click();
  await page.locator('vu-widget').getByText('Show the marker').waitFor();
  await page.goto(O + '/');
  await st(tick('psyren', 9), 'seen');
  await st(follow('psyren'), 'none');
  await sw.evaluate(() => chrome.storage.sync.remove('mute:example:psyren'));
  await op.locator('#showFollow').uncheck();
  await page.waitForTimeout(500);
  a.equal(await page.locator('.vu-follow').count(), 0);
  await op.locator('#showFollow').check();
  await st(follow('psyren'), 'behind');
  console.log('ok marqueur');
  // marquer depuis la liste sans naviguer ; double clic => un seul visionnage
  const n0 = reqs.filter((r) => r[1] == '/sync/history').length;
  await tick('psyren', 10).dblclick();
  await st(tick('psyren', 10), 'seen');
  await page.waitForTimeout(500);
  a.equal(page.url(), O + '/');
  a.equal(reqs.filter((r) => r[1] == '/sync/history').length, n0 + 1);
  await tick('psyren', 10).click();
  await st(tick('psyren', 10), 'undo');
  await tick('psyren', 10).click();
  await st(tick('psyren', 10), 'unseen');
  a(!seen[2].has('1:10'));
  console.log('ok marquer/retirer liste');
  // page serie, liste chargee en AJAX, saison devinee
  await page.goto(`${O}/anime/${RS}/`);
  await st(tick(RS, 12), 'unsure');
  a.equal(await page.locator('.vu-tick').count(), 12);
  await pill().getByText('Confirm the show').click();
  await page.waitForTimeout(200);
  await page.locator('vu-widget').getByText('Yes, that’s it').click();
  await st(tick(RS, 10), 'unseen');
  await tick(RS, 1).click();
  await st(tick(RS, 1), 'seen');
  a(seen[1].has('1:13'), [...seen[1]].join());
  await pill().getByText('Go to episode 2').waitFor();
  await page.keyboard.press('Escape');
  console.log('ok serie S2->S1E13');
  // page episode
  await page.goto(E(RS, 10));
  await pill().getByText('Mark episode 10 as watched').waitFor();
  await pill().getByText('Mark episode 10').click();
  await pill().getByText('Episode 10 watched').waitFor();
  a(seen[1].has('1:22'));
  await pill().getByText('Episode 10 watched').click();
  await page.waitForTimeout(200);
  await page.locator('vu-widget').getByText('Mark 1 to 10 as watched').click();
  console.log('mark range visible');
  await page.waitForTimeout(2500);
  a.deepEqual([...seen[1]].length, 10);
  a(seen[1].has('1:21') && !seen[1].has('1:12'));
  // langue : les fichiers présents sont proposés, et la page ouverte change aussitôt
  await op.bringToFront();
  await op.reload();
  await op.locator('#language option[value=fr]').waitFor({ state: 'attached' });
  a.deepEqual(await op.locator('#language option').evaluateAll((o) => o.map((x) => x.value)), ['', 'en', 'fr', 'xx']);
  await op.selectOption('#language', 'fr');
  await op.getByText('Sites suivis').waitFor();
  await pill().getByText('Épisode 10 vu').waitFor();
  await op.selectOption('#language', 'xx');
  await op.getByText('Xsites').waitFor();
  await op.getByText('Backup', { exact: true }).waitFor(); // non traduit : anglais
  await op.selectOption('#language', '');
  await op.getByText('Tracked sites').waitFor();
  await pill().getByText('Episode 10 watched').waitFor();
  await page.bringToFront();
  console.log('ok langues');
  // changer la serie
  await page.goto(E('inconnu-zzz', 5));
  await pill().getByText('Match the show').click();
  await page.locator('vu-widget').getByText('Find the show').click();
  await page.locator('vu-widget input[type=search]').fill('mob psycho');
  await page.locator('vu-widget .list button').first().click();
  await page.locator('vu-widget select').selectOption('2');
  await page.locator('vu-widget').getByText('season 2, episode 5').waitFor();
  await page.locator('vu-widget').getByText('Save').click();
  await pill().getByText('Mark episode 5').waitFor();
  await pill().getByText('Mark episode 5').click();
  await pill().getByText('Episode 5 watched').waitFor();
  a(seen[3].has('2:5'));
  console.log('ok association manuelle');
  // 401 + refresh unique avec rafale
  await sw.evaluate(async () => {
    const { token } = await chrome.storage.local.get('token');
    await chrome.storage.local.set({ token: { ...token, expires: 0 } });
    await chrome.storage.local.remove(['activity']);
  });
  refreshCount = 0;
  await page.goto(O + '/');
  await st(tick('psyren', 9), 'seen');
  await st(tick('mob-psycho-100', 3), 'unseen');
  a.equal(refreshCount, 1);
  console.log('ok refresh unique');
  valid.clear();
  await sw.evaluate(() => chrome.storage.local.remove(['activity']));
  await page.reload();
  await st(tick('psyren', 9), 'seen');
  a.equal(refreshCount, 2);
  console.log('ok 401');
  // ajout d'un site + autorisation (dialogue Chrome : simule)
  await op.reload();
  await op.click('#add');
  await op.fill('#exSeries', 'https://autre.tv/s/psyren/');
  await op.fill('#exEpisode', 'https://autre.tv/watch/psyren-episode-3');
  await op.waitForTimeout(200);
  console.log(await op.textContent('#test'), await op.inputValue('#pEpisode'), await op.inputValue('#hosts'));
  await op.locator('#editor').scrollIntoViewIfNeeded();
  await op.evaluate(() => {
    chrome.permissions.request = async () => false;
  });
  await op.click('#editor button[type=submit]');
  await op.getByText('but inactive').waitFor();
  console.log(
    'sites:',
    await op.locator('#sites .item').count(),
    'maps:',
    await op.locator('#maps .item').allInnerTexts(),
  );
  // device flow
  await op.click('#logout');
  await op.locator('#device').waitFor();
  await op.click('#device');
  await op.getByText('AB12CD34').waitFor();
  await op.getByText('Connected to Trakt as demo', { exact: false }).waitFor({ timeout: 15000 });
  console.log('ok code');
  // popup
  const po = await ctx.newPage();
  await po.setViewportSize({ width: 320, height: 280 });
  await po.goto(`chrome-extension://${id}/popup.html`);
  await po.waitForTimeout(400);
  // pause
  await page.bringToFront();
  await op.evaluate(async () => {
    const k = 'site:example';
    const v = (await chrome.storage.sync.get(k))[k];
    await chrome.storage.sync.set({ [k]: { ...v, enabled: false } });
  });
  await page.waitForTimeout(600);
  a.equal(await page.locator('.vu-tick,vu-widget').count(), 0);
  console.log('ok pause');
  a.deepEqual(log, []);
  console.log('tout est bon');
  await ctx.close();
  srv.close();
  fs.rmSync(X, { recursive: true, force: true });
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
