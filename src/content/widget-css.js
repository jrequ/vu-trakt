(() => {
  globalThis.VuWidgetCss = `
    :host { all: initial; }
    * { box-sizing: border-box; }
    .root { position: fixed; right: 20px; bottom: 20px; z-index: 2147483647; display: flex; flex-direction: column; align-items: flex-end; gap: 10px;
      font: 14px/1.45 system-ui, "Segoe UI", sans-serif; color: #f4f4f5; }
    button, input, select { font: inherit; color: inherit; }
    button { cursor: pointer; border: 0; }
    button:disabled { cursor: progress; opacity: .6; }
    :focus-visible { outline: 2px solid #4ade80; outline-offset: 2px; }
    svg { width: 16px; height: 16px; fill: none; stroke: currentColor; stroke-width: 2.4; stroke-linecap: round; stroke-linejoin: round; flex: none; }
    .pill { display: flex; border-radius: 12px; overflow: hidden; background: #1c1c1f; border: 1px solid #45454c; box-shadow: 0 6px 20px rgb(0 0 0 / .35); }
    .pill button, .pill a { display: flex; align-items: center; gap: 8px; min-height: 44px; padding: 0 14px; background: none; font-weight: 600; color: inherit; text-decoration: none; }
    .pill button:hover:not(:disabled), .pill a:hover { background: #303036; }
    .pill .seen { background: #15803d; color: #fff; }
    .pill .seen:hover:not(:disabled) { background: #166534; }
    .pill .more { padding: 0 12px; border-left: 1px solid #45454c; }
    .pill .more svg { stroke-width: 3; }
    .panel { width: 330px; max-width: calc(100vw - 40px); max-height: calc(100vh - 110px); overflow: auto; padding: 16px; border-radius: 14px; background: #1c1c1f; border: 1px solid #45454c; box-shadow: 0 10px 34px rgb(0 0 0 / .45); display: flex; flex-direction: column; gap: 12px; }
    .head { display: flex; align-items: flex-start; gap: 8px; justify-content: space-between; }
    .title { font-size: 16px; font-weight: 700; line-height: 1.3; color: inherit; text-decoration: none; overflow-wrap: anywhere; }
    a.title:hover { text-decoration: underline; }
    .x { background: none; padding: 4px; border-radius: 6px; } .x:hover { background: #303036; }
    p { margin: 0; } .dim { color: #b4b4bd; }
    .warn { padding: 10px 12px; border-radius: 10px; background: #3a2c0a; color: #fde68a; }
    .err { padding: 10px 12px; border-radius: 10px; background: #431616; color: #fecaca; }
    .row { display: flex; flex-wrap: wrap; gap: 8px; }
    .b { min-height: 38px; padding: 8px 12px; border-radius: 9px; background: #35353c; font-weight: 600; text-align: left; } .b:hover:not(:disabled) { background: #45454e; }
    .b.main { background: #15803d; color: #fff; } .b.main:hover:not(:disabled) { background: #166534; }
    label { display: flex; flex-direction: column; gap: 4px; color: #b4b4bd; }
    input, select { width: 100%; min-height: 38px; padding: 6px 10px; border-radius: 9px; border: 1px solid #5b5b65; background: #101012; color: #f4f4f5; }
    .list { display: flex; flex-direction: column; gap: 2px; max-height: 230px; overflow: auto; }
    .list button { background: none; text-align: left; padding: 8px 10px; border-radius: 8px; } .list button:hover { background: #303036; }
    .two { display: grid; grid-template-columns: 1.3fr 1fr; gap: 8px; align-items: end; }
  `;
})();
