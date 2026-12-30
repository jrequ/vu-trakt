const $ = (id) => document.getElementById(id);
const C = globalThis.VuCore;
const { tr } = globalThis.VuI18n;
const openOptions = async (hash = '') => {
  await chrome.tabs.create({ url: chrome.runtime.getURL('options.html') + hash });
  window.close();
};
$('options').onclick = () => openOptions();
$('login').onclick = () => openOptions();

async function showAccount() {
  const r = await chrome.runtime.sendMessage({ do: 'account' });
  const a = r?.ok ? r.data : null;
  $('account').textContent = a?.connected
    ? a.user
      ? tr('connectedAs', a.user)
      : tr('connected')
    : a?.expired
      ? tr('errSessionExpired')
      : a
        ? tr('notConnected')
        : r?.error || tr('errOffline');
  $('login').hidden = !!a?.connected;
}

async function showSite() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  let url;
  try {
    url = new URL(tab.url);
  } catch {
    return;
  }
  if (!/^https?:$/.test(url.protocol)) return;
  const host = C.cleanHost(url.hostname);
  const all = await chrome.storage.sync.get(null);
  const site = Object.keys(all)
    .filter((k) => k.startsWith('site:'))
    .map((k) => all[k])
    .find((s) => C.hostMatches(s, host));
  const act = $('act');
  act.hidden = false;
  if (!site) {
    $('site').textContent = tr('siteNotTracked', host);
    act.textContent = tr('addThisSite');
    act.onclick = () => openOptions('#add=' + encodeURIComponent(url.href));
    return;
  }
  const origins = site.hosts.map((h) => `*://*.${h}/*`);
  const ok = await chrome.permissions.contains({ origins });
  const on = site.enabled && ok;
  $('site').textContent = on
    ? tr('siteTracked', site.name)
    : ok
      ? tr('sitePaused', site.name)
      : tr('siteNeedsPermission', site.name);
  act.textContent = on ? tr('pauseHere') : tr('enableHere');
  act.className = on ? '' : 'main';
  act.onclick = async () => {
    if (!on && !ok && !(await chrome.permissions.request({ origins }))) return;
    await chrome.storage.sync.set({ ['site:' + site.id]: { ...site, enabled: !on } });
    window.close();
  };
}

globalThis.VuI18n.load().then(() => {
  globalThis.VuI18n.apply();
  showAccount();
  showSite();
});
