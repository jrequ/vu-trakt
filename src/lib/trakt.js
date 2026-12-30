// Client Trakt : connexion (PKCE ou code), jetons, file d'attente et appels API.
(() => {
  const { tr } = globalThis.VuI18n;
  const API = 'https://api.trakt.tv';
  const AUTH = 'https://auth.trakt.tv';
  const TIMEOUT_MS = 20000;

  class TraktError extends Error {
    constructor(message, code) {
      super(message);
      this.code = code;
    }
  }

  const getLocal = async (k) => (await chrome.storage.local.get(k))[k];
  const setLocal = (k, v) => chrome.storage.local.set({ [k]: v });
  const redirectUri = () => chrome.identity.getRedirectURL('trakt');
  const clientId = async () => ((await chrome.storage.sync.get('clientId')).clientId || '').trim();
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  async function authPost(path, body) {
    return fetch(AUTH + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    }).catch(() => {
      throw new TraktError(tr('errOffline'), 'network');
    });
  }

  async function saveToken(res, redirect) {
    const t = await res.json();
    const token = {
      access: t.access_token,
      refresh: t.refresh_token,
      expires: Date.now() + (t.expires_in || 7 * 86400) * 1000,
      redirect,
    };
    await chrome.storage.local.set({ token });
    await chrome.storage.local.remove('expired');
    return token;
  }

  const b64url = (buf) =>
    btoa(String.fromCharCode(...new Uint8Array(buf)))
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '');
  const random = (n) => b64url(crypto.getRandomValues(new Uint8Array(n)));

  async function requireClientId() {
    const id = await clientId();
    if (!id) throw new TraktError(tr('errNoClientId'), 'config');
    return id;
  }

  async function connect() {
    const client_id = await requireClientId();
    const redirect_uri = redirectUri();
    const verifier = random(48);
    const state = random(16);
    const challenge = b64url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
    const url =
      `${AUTH}/oauth/authorize?` +
      new URLSearchParams({
        response_type: 'code',
        client_id,
        redirect_uri,
        state,
        code_challenge: challenge,
        code_challenge_method: 'S256',
      });
    let back;
    try {
      back = await chrome.identity.launchWebAuthFlow({ url, interactive: true });
    } catch (e) {
      throw new TraktError(tr('errSignInStopped', e.message), 'auth');
    }
    const q = new URL(back).searchParams;
    if (q.get('state') !== state) throw new TraktError(tr('errSignInInvalid'), 'auth');
    if (!q.get('code'))
      throw new TraktError(q.get('error') === 'access_denied' ? tr('errDenied') : tr('errNoCode'), 'auth');
    const res = await authPost('/oauth/token', {
      code: q.get('code'),
      client_id,
      redirect_uri,
      grant_type: 'authorization_code',
      code_verifier: verifier,
    });
    if (!res.ok) {
      const e = await res.json().catch(() => ({}));
      throw new TraktError(tr('errSignInRefused', e.error_description || e.error || res.status), 'auth');
    }
    await saveToken(res, redirect_uri);
  }

  async function deviceStart() {
    const client_id = await requireClientId();
    const res = await authPost('/oauth/device/code', { client_id });
    if (!res.ok) throw new TraktError(tr('errClientIdRefused', res.status), 'auth');
    return res.json();
  }

  // -> 'ok' | 'pending' | 'slow'
  async function devicePoll(code) {
    const res = await authPost('/oauth/device/token', { code, client_id: await requireClientId() });
    if (res.ok) {
      await saveToken(res, redirectUri());
      return 'ok';
    }
    if (res.status === 400) return 'pending';
    if (res.status === 429) return 'slow';
    throw new TraktError(
      {
        404: tr('errCodeUnknown'),
        409: tr('errCodeUsed'),
        410: tr('errCodeExpired'),
        418: tr('errDenied'),
      }[res.status] || tr('errTrakt', res.status),
      'auth',
    );
  }

  async function disconnect() {
    const token = await getLocal('token');
    if (token) {
      await authPost('/oauth/revoke', { token: token.access, client_id: await clientId() }).catch(() => {});
    }
    await chrome.storage.local.remove(['token', 'expired', 'user']);
  }

  // Un jeton de rafraîchissement Trakt ne sert qu'une fois : jamais deux échanges en parallèle.
  let refreshing = null;
  function refresh(old) {
    refreshing ||= (async () => {
      const token = await getLocal('token');
      if (!token) throw new TraktError(tr('errNotConnected'), 'auth');
      if (token.access !== old.access) return token;
      const res = await authPost('/oauth/token', {
        refresh_token: token.refresh,
        client_id: await clientId(),
        redirect_uri: token.redirect,
        grant_type: 'refresh_token',
      });
      if (res.ok) return saveToken(res, token.redirect);
      if (res.status === 400 || res.status === 401) {
        await chrome.storage.local.remove('token');
        await setLocal('expired', true);
        throw new TraktError(tr('errSessionExpired'), 'auth');
      }
      throw new TraktError(tr('errUnavailable', res.status), 'server');
    })().finally(() => {
      refreshing = null;
    });
    return refreshing;
  }

  async function accessToken() {
    const token = await getLocal('token');
    if (!token) throw new TraktError(tr('errNotConnected'), 'auth');
    return token.expires - Date.now() < 36e5 ? refresh(token) : token;
  }

  // 4 lectures en parallèle ; écritures une par une, au plus une par seconde (limite Trakt).
  let running = 0;
  const waiting = [];
  async function slot(fn) {
    if (running >= 4) await new Promise((r) => waiting.push(r));
    else running++;
    try {
      return await fn();
    } finally {
      const next = waiting.shift();
      if (next) next();
      else running--;
    }
  }
  let postChain = Promise.resolve();
  let lastPost = 0;
  function postSlot(fn) {
    const p = postChain.then(async () => {
      const wait = lastPost + 1100 - Date.now();
      if (wait > 0) await sleep(wait);
      try {
        return await fn();
      } finally {
        lastPost = Date.now();
      }
    });
    postChain = p.catch(() => {});
    return p;
  }

  async function call(method, path, body) {
    let token = await accessToken();
    const client = await clientId();
    let renewed = false;
    for (let attempt = 0; ; attempt++) {
      const res = await fetch(API + path, {
        method,
        headers: {
          'Content-Type': 'application/json',
          'trakt-api-version': '2',
          'trakt-api-key': client,
          Authorization: `Bearer ${token.access}`,
        },
        body: body ? JSON.stringify(body) : undefined,
        cache: 'no-store',
        signal: AbortSignal.timeout(TIMEOUT_MS),
      }).catch(() => {
        throw new TraktError(tr('errOffline'), 'network');
      });
      if (res.ok) return res.status === 204 ? null : res.json();
      if (res.status === 401 && !renewed) {
        renewed = true;
        token = await refresh(token);
        continue;
      }
      if (res.status === 429 && attempt < 3) {
        const s = parseInt(res.headers.get('Retry-After'), 10) || 2;
        if (s <= 15) {
          await sleep(s * 1000 + 100);
          continue;
        }
        throw new TraktError(tr('errRateLimit', s), 'rate');
      }
      // Une écriture n'est jamais rejouée après une erreur serveur : elle a pu passer.
      if (res.status >= 500 && method === 'GET' && attempt < 1) {
        await sleep(1000);
        continue;
      }
      const msg = {
        401: [tr('errSessionExpired'), 'auth'],
        403: [tr('errAppRefused'), 'config'],
        404: [tr('errNotFound'), 'notfound'],
        420: [tr('errAccountLimit'), 'limit'],
        423: [tr('errLocked'), 'locked'],
      }[res.status] || [tr('errTrakt', res.status), 'server'];
      throw new TraktError(...msg);
    }
  }

  globalThis.Trakt = {
    TraktError,
    connect,
    disconnect,
    deviceStart,
    devicePoll,
    redirectUri,
    clientId,
    get: (path) => slot(() => call('GET', path)),
    post: (path, body) => postSlot(() => call('POST', path, body)),
  };
})();
