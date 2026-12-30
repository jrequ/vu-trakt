// Traductions. Les textes sont dans _locales/<code>/messages.json, le format standard de Chrome.
// Chrome ne sait suivre que la langue du navigateur : on lit les fichiers nous-mêmes pour laisser le choix.
(() => {
  let code = 'en';
  let messages = {};
  let loaded = null;

  const read = async (c) => (await fetch(chrome.runtime.getURL(`_locales/${c}/messages.json`))).json();
  const direction = () => (['ar', 'fa', 'he', 'ur'].includes(code.split('_')[0]) ? 'rtl' : 'ltr');

  // « languageCode » est traduit dans chaque fichier : Chrome nous dit ainsi quelle langue il a retenue.
  async function load() {
    const { language } = await chrome.storage.sync.get('language');
    const wanted = /^[a-z]{2,3}(_[A-Za-z0-9]+)?$/.test(language || '')
      ? language
      : chrome.i18n.getMessage('languageCode') || 'en';
    if (loaded !== wanted) {
      const en = await read('en');
      const own = wanted === 'en' ? en : await read(wanted).catch(() => null);
      code = own ? wanted : 'en';
      messages = { ...en, ...own }; // un texte pas encore traduit s'affiche en anglais
      loaded = wanted;
    }
    return { code, messages };
  }

  // Les pages web ne peuvent pas lire les fichiers : elles reçoivent les textes du service worker.
  function use(data) {
    ({ code, messages } = data);
  }

  function tr(key, ...args) {
    const text = messages[key]?.message;
    return text === undefined ? key : text.replace(/\$([1-9])/g, (_, n) => args[n - 1] ?? '');
  }

  // data-i18n="clé" : remplit l'élément. $1, $2… y replacent ses enfants, et `texte` devient <code>.
  // data-i18n-placeholder="clé" : remplit l'attribut placeholder.
  function apply(root = document) {
    if (root === document) {
      document.documentElement.lang = code.replace('_', '-');
      document.documentElement.dir = direction();
    }
    for (const el of root.querySelectorAll('[data-i18n]')) {
      const kids = [...el.children];
      const parts = (messages[el.dataset.i18n]?.message ?? el.dataset.i18n).split(/(\$[1-9]|`[^`]+`)/);
      el.replaceChildren(
        ...parts.map((part) => {
          if (/^\$[1-9]$/.test(part)) return kids[part[1] - 1] ?? '';
          if (!/^`.+`$/.test(part)) return part;
          const c = document.createElement('code');
          c.textContent = part.slice(1, -1);
          return c;
        }),
      );
    }
    for (const el of root.querySelectorAll('[data-i18n-placeholder]')) el.placeholder = tr(el.dataset.i18nPlaceholder);
  }

  // Toute langue présente dans _locales est proposée, sans liste à tenir à jour.
  async function available() {
    const root = await new Promise((ok) => chrome.runtime.getPackageDirectoryEntry(ok));
    const dir = await new Promise((ok, no) => root.getDirectory('_locales', {}, ok, no));
    const reader = dir.createReader();
    const codes = [];
    for (;;) {
      const batch = await new Promise((ok, no) => reader.readEntries(ok, no));
      if (!batch.length) break;
      codes.push(...batch.filter((e) => e.isDirectory).map((e) => e.name));
    }
    return Promise.all(codes.sort().map(async (c) => ({ code: c, name: (await read(c)).languageName?.message || c })));
  }

  globalThis.VuI18n = { load, use, tr, apply, available, direction, lang: () => code.replace('_', '-') };
})();
