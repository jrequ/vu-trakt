// Petits outils pour créer des éléments sans innerHTML.
(() => {
  const NS = 'http://www.w3.org/2000/svg';
  function icon(d) {
    const s = document.createElementNS(NS, 'svg');
    s.setAttribute('viewBox', '0 0 16 16');
    s.setAttribute('aria-hidden', 'true');
    const p = document.createElementNS(NS, 'path');
    p.setAttribute('d', d);
    s.append(p);
    return s;
  }
  const CHECK = 'M3 8.5l3.4 3.4L13 5';
  const CROSS = 'M4 4l8 8M12 4l-8 8';
  const HELP = 'M5.5 6a2.5 2.5 0 1 1 3.4 2.3c-.6.3-.9.7-.9 1.4M8 12.6v.1';
  const BOOKMARK = 'M4 2h8v12l-4-3.2L4 14z';
  const DOTS = 'M3.5 8h.01M8 8h.01M12.5 8h.01';

  function h(tag, props = {}, ...kids) {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
      if (v === undefined || v === null || v === false) continue;
      if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
      else if (k === 'value') e.value = v;
      else e.setAttribute(k, v === true ? '' : v);
    }
    e.append(...kids.flat().filter((x) => x !== null && x !== undefined && x !== false));
    return e;
  }

  globalThis.VuDom = { h, icon, CHECK, CROSS, HELP, DOTS, BOOKMARK };
})();
