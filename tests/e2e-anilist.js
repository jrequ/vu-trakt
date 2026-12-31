// L'extension réelle dans Chromium, avec un faux serveur AniList.
const { chromium } = require('playwright');
const http = require('http');
const fs = require('fs');
const path = require('path');
const a = require('assert');
const P = 'http://127.0.0.1:9912';
const X = fs.mkdtempSync(path.join(require('os').tmpdir(), 'vu-'));
fs.cpSync(path.join(__dirname, '../src'), X, { recursive: true });
const edit = (file, fn) => fs.writeFileSync(X + file, fn(fs.readFileSync(X + file, 'utf8')));
edit('/services/anilist.js', (s) =>
  s
    // le test va bien plus vite qu'une personne : sans ça il attendrait la limite par minute
    .replace('PER_MINUTE = 27', 'PER_MINUTE = 500')
    .replace("'https://graphql.anilist.co'", `'${P}/graphql'`)
    .replace("'https://anilist.co/api/v2/oauth/authorize'", `'${P}/authorize'`),
);
edit('/manifest.json', (s) => {
  const m = JSON.parse(s);
  m.host_permissions.push('http://127.0.0.1/*', '*://*.example.com/*');
  return JSON.stringify(m);
});

// ---- faux AniList
const soon = Math.floor(Date.now() / 1000) + 5 * 86400;
const mk = (id, romaji, o = {}) => ({
  id,
  type: 'ANIME',
  format: 'TV',
  status: 'FINISHED',
  episodes: 12,
  seasonYear: 2026,
  startDate: { year: 2026 },
  siteUrl: `https://anilist.co/anime/${id}`,
  synonyms: [],
  title: { romaji, english: null, native: null },
  nextAiringEpisode: null,
  relations: { edges: [] },
  ...o,
});
const sequel = (id, format = 'TV') => ({
  edges: [{ relationType: 'SEQUEL', node: { id, type: 'ANIME', format } }],
});
const DB = [
  mk(10, 'PSYREN', { status: 'RELEASING', nextAiringEpisode: { episode: 11, airingAt: soon } }),
  mk(20, 'Dorohedoro', { seasonYear: 2020, relations: sequel(21) }),
  mk(21, 'Dorohedoro Season 2', { episodes: 11 }),
  mk(30, 'Enen no Shouboutai: San no Shou', { synonyms: ['Enen no Shouboutai 3'], relations: sequel(31) }),
  mk(31, 'Enen no Shouboutai: San no Shou Part 2', { episodes: 13 }),
  mk(40, 'ONE PIECE', { status: 'RELEASING', episodes: null, nextAiringEpisode: { episode: 1181, airingAt: soon } }),
  mk(50, 'Overgeared', { status: 'RELEASING', nextAiringEpisode: { episode: 9, airingAt: soon } }),
];
const list = {
  10: { status: 'CURRENT', progress: 7, startedAt: { year: 2026 } },
  40: { status: 'CURRENT', progress: 1180, startedAt: { year: 2015 } },
  50: { status: 'DROPPED', progress: 3, startedAt: { year: 2026 } },
};
let reqs = [];
let saves = [];
let limitOnce = false;
let valid = true;
const words = (s) => s.toLowerCase().split(/\W+/).filter(Boolean);
const srv = http
  .createServer((q, r) => {
    let body = '';
    q.on('data', (d) => (body += d)).on('end', () => {
      const J = (o, s = 200, h = {}) => {
        r.writeHead(s, { 'content-type': 'application/json', ...h });
        r.end(JSON.stringify(o));
      };
      const u = new URL(q.url, P);
      if (u.pathname === '/authorize') {
        a.deepEqual([...u.searchParams], [['client_id', '123'], ['response_type', 'token']]); // prettier-ignore
        r.writeHead(302, {
          location: `https://hollppehibjfljplijdfbgbpijhfhajo.chromiumapp.org/anilist#access_token=TOK&token_type=Bearer&expires_in=31536000`,
        });
        return r.end();
      }
      const { query, variables: v } = JSON.parse(body);
      reqs.push(query);
      if (limitOnce) {
        limitOnce = false;
        return J({ data: null, errors: [{ message: 'Too Many Requests.', status: 429 }] }, 429, { 'retry-after': '1' });
      }
      if (!valid) return J({ data: null, errors: [{ message: 'Invalid token', status: 400 }] }, 400);
      a.equal(q.headers.authorization, 'Bearer TOK');
      const entry = (id) => list[id] && { mediaId: +id, ...list[id] };
      if (/Viewer/.test(query)) return J({ data: { Viewer: { id: 7, name: 'demo' } } });
      if (/SaveMediaListEntry/.test(query)) {
        saves.push(v);
        const old = list[v.id];
        list[v.id] = { status: v.status, progress: v.progress, startedAt: v.start || old?.startedAt || { year: null } };
        return J({ data: { SaveMediaListEntry: entry(v.id) } });
      }
      if (/MediaListCollection/.test(query)) {
        a.equal(v.u, 7);
        const full = /media \{/.test(query);
        const entries = Object.keys(list).map((id) => (full ? { media: DB.find((m) => m.id == id) } : entry(id)));
        return J({ data: { MediaListCollection: { lists: [{ entries }] } } });
      }
      if (/id_in/.test(query))
        return J({ data: { Page: { media: v.ids.map((id) => ({ id, mediaListEntry: entry(id) || null })) } } });
      if (/search: \$q/.test(query)) {
        const w = words(v.q);
        const media = DB.map((m) => ({
          m,
          n: w.filter((x) => [m.title.romaji, ...m.synonyms].some((t) => words(t).includes(x))).length,
        }))
          .filter((x) => x.n >= Math.min(2, w.length))
          .sort((x, y) => y.n - x.n)
          .map((x) => x.m);
        return J({ data: { Page: { media } } });
      }
      if (/Media\(id/.test(query)) return J({ data: { Media: DB.find((m) => m.id === v.id) } });
      J({ errors: [{ message: 'unknown', status: 400 }] }, 400);
    });
  })
  .listen(9912);

// ---- fausses pages du site
const O = 'https://example.com';
const E = (s, n) => `${O}/anime/${s}/${s}-${String(n).padStart(2, '0')}-vostfr/`;
const card = (t, s, ns) =>
  `<div><h3><a href="${O}/anime/${s}/">${t}</a></h3>${ns.map((n) => `<p><a href="${E(s, n)}">${n}</a></p>`).join('')}</div>`;
const home =
  card('PSYREN', 'psyren', [11, 10, 9, 8, 7]) +
  card('Dorohedoro 2', 'dorohedoro-2', [2, 1]) +
  card('Enen no Shouboutai 3', 'enen-no-shouboutai-3', [12, 1]) +
  card('One Piece', 'one-piece', [1180, 1179]) +
  card('Overgeared', 'overgeared', [4, 3]) +
  card('Inconnu Zzz', 'inconnu-zzz', [1]);

(async () => {
  const ctx = await chromium.launchPersistentContext('', {
    channel: 'chromium',
    executablePath: process.env.CHROMIUM_PATH || undefined,
    headless: true,
    locale: 'en-US',
    viewport: { width: 900, height: 800 },
    args: ['--lang=en-US', `--disable-extensions-except=${X}`, `--load-extension=${X}`],
  });
  await ctx.route('https://example.com/**', (r) => {
    const p = new URL(r.request().url()).pathname;
    r.fulfill({
      contentType: 'text/html',
      body: `<!doctype html><meta charset=utf-8>${p === '/' ? home : '<h1>x</h1>'}`,
    });
  });
  const sw = ctx.serviceWorkers()[0] || (await ctx.waitForEvent('serviceworker'));
  const id = sw.url().split('/')[2];
  const log = [];
  sw.on('console', (m) => log.push('sw ' + m.text()));
  const page = await ctx.newPage();
  page.on('pageerror', (e) => log.push('page ' + e));
  const op = await ctx.newPage();
  op.on('pageerror', (e) => log.push('opt ' + e));
  const w = page.locator('vu-widget');
  const tick = (s, n) => page.locator(`a[href="${E(s, n)}"] .vu-tick`);
  const mark = (s) => page.locator(`h3 a[href="${O}/anime/${s}/"] .vu-follow`);
  const st = async (l, v) => {
    for (let i = 0; i < 80 && (await l.getAttribute('data-s')) !== v; i++) await page.waitForTimeout(100);
    a.equal(await l.getAttribute('data-s'), v);
  };

  // par défaut Trakt, puis choix d'AniList : la page ouverte suit
  await op.goto(`chrome-extension://${id}/options.html`);
  await op.setInputFiles('#file', path.join(__dirname, '../examples/example-site.json'));
  await op.getByText('Import complete').waitFor();
  await page.goto(O + '/');
  await w.getByText('Connect Trakt').waitFor();
  await op.locator('[name=service][value=anilist]').check();
  await op.getByText('AniList account').waitFor();
  await w.getByText('Connect AniList').waitFor();
  a.match(await op.textContent('#redirect'), /chromiumapp\.org\/anilist$/);
  a.equal(await op.locator('#device').isVisible(), false);
  if (process.env.SHOTS) await op.screenshot({ path: process.env.SHOTS + '/al-options.png' });
  console.log('ok choix du service');

  await op.fill('#clientId', 'secret-abc');
  await op.click('#login');
  await op.getByText('is a number').waitFor();
  await op.fill('#clientId', '123');
  await op.click('#login');
  await op.getByText('Connected to AniList as demo').waitFor();
  console.log('ok connexion');

  await page.bringToFront();
  await st(tick('psyren', 7), 'seen');
  await st(tick('psyren', 8), 'unseen');
  await st(tick('dorohedoro-2', 1), 'unseen');
  await st(tick('enen-no-shouboutai-3', 12), 'unseen');
  await st(tick('one-piece', 1180), 'seen');
  await st(tick('inconnu-zzz', 1), 'unknown');
  await st(mark('psyren'), 'behind');
  await st(mark('one-piece'), 'current');
  await st(mark('dorohedoro-2'), 'none');
  await st(mark('overgeared'), 'none'); // abandonnée sur AniList
  console.log('ok accueil, requêtes :', reqs.length);

  // le suivant : direct
  await tick('psyren', 8).click();
  await st(tick('psyren', 8), 'seen');
  a.equal(list[10].progress, 8);
  // sauter un épisode : confirmation, et rien n'est écrit si on annule
  await tick('psyren', 10).click();
  await w.getByText('episodes 9 to 10 will all be marked as watched').waitFor();
  if (process.env.SHOTS) await page.screenshot({ path: process.env.SHOTS + '/al-confirm.png' });
  await w.getByText('Cancel').click();
  await st(tick('psyren', 10), 'unseen');
  a.equal(list[10].progress, 8);
  await tick('psyren', 10).click();
  await w.getByText('Confirm', { exact: true }).click();
  await st(tick('psyren', 9), 'seen');
  await st(mark('psyren'), 'current');
  a.equal(list[10].progress, 10);
  // retirer le dernier : double clic habituel ; retirer plus tôt : confirmation
  await tick('psyren', 10).click();
  await tick('psyren', 10).click();
  await st(tick('psyren', 10), 'unseen');
  a.equal(list[10].progress, 9);
  await tick('psyren', 8).click();
  await tick('psyren', 8).click();
  await w.getByText('episodes 8 to 9 will all be marked as not watched').waitFor();
  await w.getByText('Cancel').click();
  a.equal(list[10].progress, 9);
  console.log('ok compteur');

  // compteur avancé ailleurs entre-temps : on ne le fait jamais reculer
  list[10].progress = 11;
  await tick('psyren', 10).click();
  await st(tick('psyren', 11), 'seen');
  a.equal(list[10].progress, 11);
  console.log('ok compteur modifié ailleurs');

  // nouvelle série : date de début, puis fin de saison
  await tick('dorohedoro-2', 1).click();
  await st(tick('dorohedoro-2', 1), 'seen');
  a.deepEqual([list[21].status, list[21].progress, saves.at(-1).start.year], ['CURRENT', 1, new Date().getFullYear()]);
  await page.goto(E('dorohedoro-2', 11));
  await w.getByText('Mark episode 11 as watched').click();
  await w.getByText('Confirm', { exact: true }).click();
  await w.getByText('Episode 11 watched').waitFor();
  a.deepEqual([list[21].status, list[21].progress], ['COMPLETED', 11]);
  a.equal(saves.at(-1).start, undefined);
  console.log('ok début et fin de saison');

  // saison en deux fiches : le 13 du site est le 1 de la suite, à confirmer une fois
  await page.goto(E('enen-no-shouboutai-3', 13));
  await w.getByText('Confirm the show').click();
  await w.getByText('Part 2, episode 1').waitFor();
  if (process.env.SHOTS) await page.screenshot({ path: process.env.SHOTS + '/al-spill.png' });
  await w.getByText('Yes, that’s it').click();
  await w.getByRole('button', { name: 'Mark 1 to 13 as watched' }).click();
  await w.getByText('Episode 13 watched').waitFor();
  a.deepEqual([list[30].progress, list[30].status, list[31].progress], [12, 'COMPLETED', 1]);
  console.log('ok saison en deux parties');

  // association à la main
  await page.goto(E('inconnu-zzz', 1));
  await w.getByText('Match the show').click();
  await w.getByText('Find the show').click();
  await w.locator('input[type=search]').fill('https://anilist.co/anime/20');
  await w.locator('.list button').first().click();
  await w.getByText('Episode 1 on the site → Dorohedoro, episode 1').waitFor();
  a.equal(await w.locator('select').count(), 0);
  await w.getByText('Save', { exact: true }).click();
  await w.getByText('Mark episode 1 as watched').waitFor();
  console.log('ok association');

  // limite de requêtes : attend puis reprend, sans double écriture
  const before = saves.length;
  limitOnce = true;
  await w.getByText('Mark episode 1 as watched').click();
  await w.getByText('Episode 1 watched').waitFor();
  a.equal(saves.length, before + 1);
  console.log('ok limite de requêtes');

  // les réglages des deux services cohabitent
  const keys = await sw.evaluate(async () => Object.keys(await chrome.storage.sync.get(null)));
  a.ok(keys.includes('al:map:example:inconnu-zzz') && keys.includes('al:clientId') && !keys.includes('clientId'));
  a.ok(!keys.some((k) => k.startsWith('map:')));
  await op.bringToFront();
  await op.reload();
  await op.locator('#maps').getByText('Dorohedoro', { exact: true }).waitFor();
  await op.locator('[name=service][value=trakt]').check();
  await op.getByText('Trakt account').waitFor();
  await op.locator('#maps').getByText('None.').waitFor();
  a.equal(await op.inputValue('#clientId'), '');
  await op.locator('[name=service][value=anilist]').check();
  await op.getByText('Connected to AniList as demo').waitFor();
  console.log('ok aller-retour entre services');

  // accès retiré
  valid = false;
  await sw.evaluate(() => chrome.storage.local.remove('al:list'));
  await page.goto(O + '/');
  await w.getByText('Connect AniList').waitFor();
  console.log('ok accès retiré');

  a.deepEqual(log, []);
  console.log('tout est bon');
  await ctx.close();
  srv.close();
  fs.rmSync(X, { recursive: true, force: true });
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
