const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
const script = html.match(/<script>([\s\S]*?)<\/script>/)?.[1];
assert.ok(script, 'Bianca client script is present');
const context = {};
vm.runInNewContext(script + '\nthis.compactHistory = compactHistory;', context);

test('long chats retain intake and latest question within API limits', () => {
  const history = [{ role: 'user', content: 'Synthetic intake' }];
  for (let i = 0; i < 55; i++) {
    history.push({ role: 'assistant', content: 'Synthetic reply ' + i });
    history.push({ role: 'user', content: 'Synthetic question ' + i });
  }
  const request = context.compactHistory(history);
  assert.equal(request[0].content, 'Synthetic intake');
  assert.equal(request.at(-1).content, 'Synthetic question 54');
  assert.ok(request.length <= 40);
  assert.ok(request.reduce((n, m) => n + m.content.length, 0) <= 64000);
  assert.equal(history.length, 111, 'local conversation stays intact');
});

test('large prior replies are trimmed before the request', () => {
  const history = [{ role: 'user', content: 'Synthetic intake' }];
  for (let i = 0; i < 30; i++) {
    history.push({ role: 'assistant', content: 'x'.repeat(3000) });
    history.push({ role: 'user', content: 'Synthetic question ' + i });
  }
  const request = context.compactHistory(history);
  assert.equal(request[0].content, 'Synthetic intake');
  assert.equal(request.at(-1).content, 'Synthetic question 29');
  assert.ok(request.reduce((n, m) => n + m.content.length, 0) <= 64000);
});
