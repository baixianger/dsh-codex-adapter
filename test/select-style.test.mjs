import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('all three Codex pickers reserve space for the inset DSH chevron', async () => {
  const source = await readFile(new URL('../lib/client.js', import.meta.url), 'utf8');
  assert.equal(source.match(/h\("select", \{ className: "dshCodexSelect"/g)?.length, 3);
  const css = source.match(/\.dshCodexSelect\s*\{[^{}]*appearance: none;[^{}]*\}/)?.[0] ?? '';
  assert.match(css, /padding: 6px 32px 6px 10px/);
  assert.match(css, /background-position: right 12px center/);
  assert.match(css, /background-size: 12px 12px/);
  assert.match(css, /data:image\/svg\+xml,.*%2381858C/);
});
