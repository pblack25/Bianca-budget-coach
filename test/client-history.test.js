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

for (const mode of ['plan', 'follow-up', 'limit', 'network']) {
  test('New Budget isolates a pending ' + mode, async () => {
    const elements = {};
    const field = id => elements[id] ??= { value: '', style: {}, remove() {} };
    const pending = [];
    const events = [];
    const client = {
      document: { getElementById: field },
      window: { _biancaCode: 'SYNTHETICCODE123' },
      fetch: () => new Promise((resolve, reject) => pending.push({ resolve, reject }))
    };
    vm.runInNewContext(script, client);
    Object.assign(client, {
      updateBar() {}, showScreen() {}, showTyping() {},
      buildIntakeMessage: () => 'Synthetic new intake',
      addMessage: (...args) => events.push(args),
      removeTyping: () => events.push('removed'),
      showError: () => events.push('error')
    });
    field('chat-input').value = 'Synthetic old question';
    const old = mode === 'plan' ? client.startChat() : client.sendMsg();
    client.restartSession();
    events.length = 0;
    const current = client.startChat();
    const respond = (index, data, status = 200) =>
      pending[index].resolve({ status, text: async () => JSON.stringify(data) });
    if (mode === 'network') pending[0].reject(new Error('offline'));
    else if (mode === 'limit') respond(0, { error: 'limit_reached', messages_used: 5, messages_limit: 5 }, 429);
    else respond(0, { text: 'Old answer', usage: { used: 1, limit: 5 } });
    await old;
    assert.equal(events.length, 0);
    assert.equal(field('usage-display').textContent, '');
    assert.equal(field('chat-input').disabled, true);
    assert.equal(field('chat-input').value, '');
    respond(1, { text: 'New answer' });
    await current;
    assert.equal(events[0][1], 'New answer');
    assert.equal(field('chat-input').disabled, false);
    assert.equal(vm.runInContext('apiHistory.map(m => m.content).join("|")', client),
      'Synthetic new intake|New answer');
  });
}

function intake(values) {
  const fields = {};
  const field = id => fields[id] ??= { value: '', style: {} };
  for(const [id, value] of Object.entries(values)) field(id).value = value;
  field('state').value = 'VA';
  const client = { document: { getElementById: field, querySelectorAll: () => [{ textContent: 'Synthetic' }] } };
  vm.runInNewContext(script, client);
  client.updateBar();
  return { field, client };
}

test('balanced cents stay balanced and explicit zero remains distinct from missing', () => {
  const { field, client } = intake({ income: '0.30', rent: '.10', gas: '0.20', car: '0' });
  assert.equal(field('budget-bar').className, 'budget-bar ok');
  assert.equal(field('total-amt').textContent, '$0.30');
  const summary = client.buildIntakeMessage();
  assert.ok(summary.includes('Car payment: $0.00'));
  assert.ok(summary.includes('NOT confirmed surplus): $0.00'));
  assert.ok(summary.includes('unknown, not zero): Utilities'));
});

test('one cent short is consistent across display and intake', () => {
  const { field, client } = intake({ income: '1234', rent: '1234.01' });
  assert.equal(field('budget-status').textContent, '$0.01 over budget');
  assert.ok(client.buildIntakeMessage().includes('NOT confirmed surplus): -$0.01'));
});

test('invalid entries cannot silently become blank expenses or rounded costs', () => {
  const { field, client } = intake({ income: '500', rent: '1.005' });
  assert.equal(field('submit-btn').disabled, true);
  field('rent').value = '';
  field('rent').validity = { badInput: true };
  client.updateBar();
  assert.equal(field('submit-btn').disabled, true);
  field('rent').validity.badInput = false;
  client.updateBar();
  assert.equal(field('submit-btn').disabled, false);
});
