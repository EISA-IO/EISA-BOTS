// The import map is an inline script, allowed by hash in the CSP. Editing the
// map without updating the hash silently breaks the whole UI; this catches it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

test('CSP hash matches the inline import map', () => {
  const html = readFileSync(new URL('../src/renderer/index.html', import.meta.url), 'utf8');
  const map = /<script type="importmap">([\s\S]*?)<\/script>/.exec(html)?.[1];
  assert.ok(map, 'import map present');
  const hash = createHash('sha256').update(map).digest('base64');
  assert.ok(html.includes(`'sha256-${hash}'`), `CSP must allow 'sha256-${hash}'`);
});
