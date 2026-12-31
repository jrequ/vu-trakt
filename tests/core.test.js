require('../src/lib/core.js');
const t = require('node:test'),
  a = require('node:assert');
const C = globalThis.VuCore,
  S = require('../examples/example-site.json').data['site:example'];
const B = 'https://example.com/anime/';
t('urls', () => {
  const c = (u) => {
    const r = C.classify(S, u);
    return r && [r.type, r.key, r.ep];
  };
  const s = 'a-returners-magic-should-be-special-2';
  a.deepEqual(c(`${B}${s}/`), ['series', s, null]);
  a.deepEqual(c(`${B}${s}/${s}-10-vostfr/`), ['episode', s, 10]);
  a.deepEqual(c(`${B}psyren-vf/psyren-07-vf/`), ['episode', 'psyren', 7]);
  a.deepEqual(c(`${B}x-2/x-2-10-vostfr-2/`), ['episode', 'x-2', 10]);
  a.deepEqual(c(`${B}mob-psycho-100/mob-psycho-100-03-vostfr`), ['episode', 'mob-psycho-100', 3]);
  a.equal(c('https://example.com/'), null);
  a.equal(c('https://autre.tv/anime/x/'), null);
  a.equal(c('https://example.com.evil.com/anime/x/'), null);
  a.equal(c('https://www.example.com/anime/x/')[1], 'x');
});
t('guess', () => {
  const s = 'a-returners-magic-should-be-special-2';
  let g = C.guessPatterns(`${B}${s}/`, `${B}${s}/${s}-10-vostfr/`);
  a.equal(g.seriesPattern, '/anime/{series}/');
  a.equal(g.episodePattern, '/anime/{series}/{*}-{ep}-{lang}{*}/');
  const chk = (s, e, x, noSeries) => {
    const g = C.guessPatterns(noSeries ? '' : s, e);
    const site = { hosts: ['a.tv'], ...g };
    const r = C.classify(site, e);
    a.ok(r, JSON.stringify(g));
    a.deepEqual([r.slug, r.season, r.ep], x, JSON.stringify(g));
    const q = C.classify(site, s);
    if (!noSeries) a.equal(q && q.type, 'series', JSON.stringify(g));
  };
  chk('https://a.tv/serie/dark/', 'https://a.tv/serie/dark/saison-2/episode-5', ['dark', 2, 5]);
  chk('https://a.tv/anime/zom-100', 'https://a.tv/watch/zom-100-episode-5', ['zom-100', null, 5]);
  chk('https://a.tv/anime/zom-100', 'https://a.tv/watch/zom-100?ep=12', ['zom-100', null, 12]);
  chk('https://a.tv/s/foo-2/', 'https://a.tv/foo-2-14-vf/', ['foo-2', null, 14]);
  chk('https://a.tv/s/foo-2/', 'https://a.tv/s/foo-2/14', ['foo-2', null, 14]);
  chk('', 'https://a.tv/watch/foo-episode-3', ['foo', null, 3], true);
  a.throws(() => C.guessPatterns('', 'https://a.tv/about'));
});
t('titres', () => {
  const f = (x) => {
    const r = C.splitTitle(x);
    return [r.base, r.season, r.strong, r.part];
  };
  a.deepEqual(f('a returners magic 2'), ['a returners magic', 2, false, null]);
  a.deepEqual(f('Foo Saison 3 VF'), ['Foo', 3, true, null]);
  a.deepEqual(f('foo 2nd season'), ['foo', 2, true, null]);
  a.deepEqual(f('mob psycho 100'), ['mob psycho 100', null, false, null]);
  a.deepEqual(f('mob psycho 100 iii'), ['mob psycho 100', 3, false, null]);
  a.deepEqual(f('foo 2 part 2'), ['foo', 2, false, 2]);
  a.deepEqual(f('PSYREN (VF)'), ['PSYREN', null, false, null]);
  a.equal(C.norm("A Returner's Magic"), C.norm('a-returners-magic'));
});
t('numerotation', () => {
  const mk = (n, c, start, first = 1) => ({
    n,
    eps: Array.from({ length: c }, (_, i) => ({
      n: first + i,
      t: `e${i}`,
      a: new Date(start + i * 7 * 864e5).toISOString(),
    })),
  });
  const y = 365 * 864e5,
    b = Date.UTC(2023, 9, 1);
  const two = [mk(1, 12, b), mk(2, 12, b + 3 * y)];
  a.deepEqual(C.placeSeason(two, 2), { season: 2, first: 1, sure: true });
  const one = [{ n: 1, eps: [...mk(1, 12, b).eps, ...mk(1, 12, b + 3 * y, 13).eps] }];
  a.deepEqual(C.placeSeason(one, 2), { season: 1, first: 13, sure: false });
  a.equal(C.resolve({ season: 1, first: 13, mode: 'auto' }, one, 10).e, 22);
  let r = C.resolve({ season: 1, first: 1, mode: 'auto', loose: true }, two, 14);
  a.deepEqual([r.s, r.e], [2, 2]);
  a.equal(C.resolve({ season: 2, first: 1, mode: 'auto' }, two, 14), null);
  const op = [mk(1, 61, b), mk(2, 16, b + 2 * y, 62)];
  r = C.resolve({ season: 'abs' }, op, 70);
  a.deepEqual([r.s, r.e], [2, 70]);
  a.deepEqual(C.placeSeason(op, 2), { season: 2, first: 62, sure: true });
});

t('french wildcard names still work', () => {
  const old = { ...S, seriesPattern: '/anime/{serie}/', episodePattern: '/anime/{serie}/{*}-{ep}-{langue}{*}/' };
  const url = `${B}foo-2/foo-2-10-vostfr/`;
  a.deepEqual(C.classify(old, url), C.classify(S, url));
  a.equal(C.validatePattern(old.episodePattern, true), null);
  a.deepEqual(C.validatePattern('/anime/{nope}/'), ['errWildcard', '{nope}']);
  a.deepEqual(C.validatePattern('/anime/{ep}/'), ['errPatternMissing', '{series}']);
});

t('the language may be missing from the address', () => {
  const c = (path) => {
    const r = C.classify(S, B + path);
    return r && [r.type, r.key, r.ep];
  };
  a.deepEqual(c('foo/foo-07/'), ['episode', 'foo', 7]);
  a.deepEqual(c('foo-vf/foo-07-vf/'), ['episode', 'foo', 7]);
  a.deepEqual(c('foo-2/foo-2-10/'), ['episode', 'foo-2', 10]);
  a.deepEqual(c('foo-2/foo-2-10-vostfr-2/'), ['episode', 'foo-2', 10]);
  a.equal(c('foo-2/foo-2-film-vostfr/'), null);
  a.equal(c('foo-2/foo-2/'), null);
});

t('followed shows', () => {
  const day = 864e5;
  const now = Date.UTC(2026, 11, 30);
  const eps = (n, first, start) =>
    Array.from({ length: n }, (_, i) => ({ n: first + i, a: new Date(start + i * 7 * day).toISOString() }));
  // Saison 1 diffusée ; saison 2 : 3 épisodes sortis, le 4e à venir.
  const show = [
    { n: 1, eps: eps(12, 1, now - 400 * day) },
    { n: 2, eps: eps(4, 1, now - 15 * day) },
  ];
  const f = (map, resolved, seen) => C.followState(map, show, resolved, seen, now);
  const s2 = { season: 2, first: 1 };
  a.equal(f(s2, [], {}), null);
  a.equal(f(s2, [], { '1:12': 1 }), null); // une autre saison ne compte pas
  a.equal(f(s2, [], { '2:1': 1 }), 'behind');
  a.equal(f(s2, [], { '2:3': 1 }), 'current'); // le 4e n'est pas encore sorti ; un trou avant n'y change rien
  a.equal(f({ season: 1, first: 1 }, [{ s: 1 }], { '1:12': 1 }), 'current');
  a.equal(f({ season: 1, first: 1 }, [{ s: 2 }], { '1:12': 1 }), 'behind'); // numérotation continue
  a.equal(f({ season: 'abs' }, [], { '1:12': 1 }), 'behind');
  a.equal(f({ season: 1, first: 7 }, [], { '1:6': 1 }), null); // vu dans la partie précédente
});

t('one entry per season', () => {
  const mk = (n, title, count) => ({ n, title, eps: Array.from({ length: count }, (_, i) => ({ n: i + 1, a: null })) });
  const chain = [mk(1, 'Foo 3', 12), mk(2, 'Foo 3 Part 2', 13)];
  const r = (first, ep) => {
    const x = C.resolveChain({ season: 1, first }, chain, ep);
    return x && [x.s, x.e, x.entry];
  };
  a.deepEqual(r(1, 12), [1, 12, 'Foo 3']);
  a.deepEqual(r(1, 13), [2, 1, 'Foo 3 Part 2']);
  a.deepEqual(r(5, 1), [1, 5, 'Foo 3']);
  a.equal(r(1, 0), null);
  a.equal(r(1, 26), null);
});
