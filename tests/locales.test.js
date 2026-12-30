const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const SRC = path.join(__dirname, '../src');
const LOCALES = path.join(SRC, '_locales');
const read = (code) => JSON.parse(fs.readFileSync(path.join(LOCALES, code, 'messages.json'), 'utf8'));
const args = (text) => [...new Set(text.match(/\$[1-9]/g))].sort().join();
const en = read('en');

for (const code of fs.readdirSync(LOCALES)) {
  test(`locale ${code}`, (t) => {
    const messages = read(code);
    assert.equal(messages.languageCode?.message, code, 'languageCode must match the folder name');
    assert.ok(messages.languageName?.message, 'languageName is required');
    for (const [key, { message }] of Object.entries(messages)) {
      assert.ok(en[key], `unknown key: ${key}`);
      assert.equal(args(message), args(en[key].message), `${key}: same $1, $2… as English`);
    }
    // A partial translation is accepted: missing texts are shown in English.
    const missing = Object.keys(en).filter((key) => !messages[key]);
    if (missing.length) t.diagnostic(`${missing.length} not translated yet: ${missing.join(', ')}`);
  });
}

test('every key used in the code exists, and none is left over', () => {
  const files = fs.readdirSync(SRC, { recursive: true }).filter((f) => /\.(js|html)$/.test(f));
  const code = files.map((f) => fs.readFileSync(path.join(SRC, f), 'utf8')).join('\n');
  const used = new Set(['languageCode', 'languageName', 'appDescription']);
  const patterns = [/\btr\(\s*'(\w+)'/g, /data-i18n(?:-placeholder)?="(\w+)"/g, /'(err[A-Z]\w+)'/g];
  for (const re of patterns) for (const m of code.matchAll(re)) used.add(m[1]);
  assert.deepEqual(
    [...used].filter((k) => !en[k]),
    [],
  );
  assert.deepEqual(
    Object.keys(en).filter((k) => !used.has(k)),
    [],
  );
});
