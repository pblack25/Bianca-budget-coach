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

test('later budget corrections survive both history limits without altering the chat', () => {
  const history = [{ role: 'user', content: 'Synthetic income 3000' }];
  for(let i=0;i<45;i++) {
    history.push({role:'assistant', content:'x'.repeat(4000)},
      {role:'user',content:i===0 ? 'Correction: income is 2400' : 'Question '+i});
  }
  const original = JSON.stringify(history);
  const request = context.compactHistory(history);
  assert.equal(request.filter(m=>m.role==='user').map(m=>m.content).join('\n\n'),
    history.filter(m=>m.role==='user').map(m=>m.content).join('\n\n'));
  assert.equal(request.at(-2).content,history.at(-2).content);
  assert.ok(request.length<=40 && request.every(m=>m.content.length<=16000));
  assert.ok(request.reduce((n,m)=>n+m.content.length,0)<=64000);
  assert.equal(JSON.stringify(history),original);
});

test('too much user context stops before a network request', async () => {
  let calls=0;
  const client={window:{_biancaCode:'SYNTHETICCODE123'}, fetch(){ calls++; }};
  vm.runInNewContext(script,client);
  const history=Array.from({length:5},()=>({role:'user',content:'x'.repeat(15000)}));
  await assert.rejects(client.callBianca(history,0),/New Budget/);
  assert.equal(calls,0);
});

test('a pasted access code stays editable and out of the transcript', async () => {
  const value = 'Check syntheticcode123 please';
  const input = {value};
  let warning;
  const client = {window:{_biancaCode:'SYNTHETICCODE123'}, document:{getElementById:()=>input}};
  vm.runInNewContext(script,client);
  client.showError = msg => { warning = msg; };
  client.addMessage = () => assert.fail('must not display the code');
  client.fetch = () => assert.fail('must not send the code');
  await client.sendMsg();
  assert.equal(input.value,value);
  assert.match(warning,/Remove your access code/);
  assert.doesNotMatch(warning,/syntheticcode123/i);
});

test('skipping kids differs from explicitly choosing zero', () => {
  assert.match(html, /<select id="kids">\s*<option value="">/);
  for (const [kids,expected] of [['','Not provided'],['0','0'],['5+','5+']]) {
    const {client} = intake({income:'2000',kids});
    assert.ok(client.buildIntakeMessage().includes('Kids: '+expected+'\n'));
  }
});

test('clear session requires confirmation and removes local budget, code and history', () => {
  const fields = {};
  const field = id => fields[id] ??= {value:'synthetic',style:{},textContent:'synthetic'};
  let screen, removed;
  const client = {window:{confirm:()=>false,_biancaCode:'synthetic'},document:{
    getElementById:field,
    querySelectorAll:q=>q.includes('.selected') ? [{classList:{remove:k=>removed=k}}] :
      [field('income'),field('state'),field('code-input')]
  }};
  vm.runInNewContext(script+'\napiHistory=[{content:"synthetic"}];',client);
  client.showScreen = id => screen=id;
  client.setSendEnabled = ()=>{};
  client.clearSession();
  assert.equal(client.window._biancaCode,'synthetic');
  assert.equal(vm.runInContext('apiHistory.length',client),1);
  client.window.confirm=()=>true;
  client.clearSession();
  assert.equal(client.window._biancaCode,undefined);
  for(const id of ['income','state','code-input','chat-input']) assert.equal(field(id).value,'');
  assert.equal(field('total-amt').textContent,'');
  assert.equal(removed,'selected');
  assert.equal(vm.runInContext('apiHistory.length',client),0);
  assert.equal(vm.runInContext('budgetVersion',client),1);
  assert.equal(screen,'accesscode');
});

test('failed initial plan waits for one explicit retry and preserves intake', async () => {
  let retry, calls=0;
  const fields={};
  const field=id=>fields[id]??={style:{}, remove(){},appendChild(btn){retry=btn;}};
  const client={document:{getElementById:field,createElement:()=>({scrollIntoView(){}})}};
  vm.runInNewContext(script,client);
  client.updateBar=client.showScreen=client.addMessage=client.showError=()=>{};
  field('income').value='3100';
  client.buildIntakeMessage=()=>field('income').value;
  client.callBianca=async history=>{
    assert.equal(history[0].content,'3100');
    if(++calls===1) throw new Error('Offline');
    return 'Synthetic plan';
  };
  await client.startChat();
  assert.equal(calls,1);
  assert.equal(field('chat-input').disabled,true);
  await Promise.all([retry.onclick(),retry.onclick()]);
  assert.equal(calls,2);
  assert.equal(field('chat-input').disabled,false);
  assert.equal(vm.runInContext('apiHistory.length',client),2);
});

test('failed follow-up is editable without another automatic request',async()=>{
  let calls=0;
  const input={value:'Synthetic question',style:{}};
  const client={window:{},document:{getElementById:()=>input}};
  vm.runInNewContext(script,client);
  client.addMessage=client.showError=client.showTyping=client.removeTyping=()=>{};
  client.callBianca=async()=>{calls++;throw new Error('Offline');};
  await client.sendMsg();
  assert.equal(input.value,'Synthetic question');
  assert.equal(input.disabled,false);
  assert.equal(calls,1);
});

test('finite remaining replies override legacy unlimited flags and invalid counts clear',()=>{
  const el={style:{}};
  const client={document:{getElementById:()=>el}};
  vm.runInNewContext(script,client);
  for(const [used,limit,label] of [[1,100,'99 replies left'],[999998,999999,'1 reply left'],
    [100,100,'0 replies left'],[101,100,''],[1,undefined,'']]){
    client.updateUsageDisplay(used,limit,true);
    assert.equal(el.textContent,label);
  }
});

test('per-turn limits preserve corrections even in a short chat with a large AI reply',()=>{
  const history=[
    {role:'user',content:'Synthetic intake'},
    {role:'assistant',content:'x'.repeat(16001)},
    {role:'user',content:'Correction: rent is $900'},
    {role:'assistant',content:'y'.repeat(16000)},
    {role:'user',content:'What remains?'}
  ];
  assert.deepEqual(context.compactHistory(history),[history[0],...history.slice(2)]);
  assert.equal(history.length,5);
  assert.throws(()=>context.compactHistory([{role:'user',content:'z'.repeat(16001)}]),/shorten/);
});

test('oversized follow-up stays editable before transcript or network activity', async()=>{
  const input={value:'x'.repeat(16001)};
  let warning;
  const client={document:{getElementById:()=>input},window:{}};
  vm.runInNewContext(script,client);
  client.showError=message=>{warning=message;};
  client.addMessage=client.fetch=()=>assert.fail('should stop locally');
  await client.sendMsg();
  assert.equal(input.value.length,16001);
  assert.match(warning,/16,000/);
});

test('browser refuses redirects for access checks and budget submissions',async()=>{
  const calls=[];
  const field={value:'SYNTHETICCODE123'};
  const client={document:{getElementById:()=>field},window:{},
    fetch:async(url,options)=>{calls.push(options.redirect);throw new TypeError('redirect refused');}};
  vm.runInNewContext(script,client);
  await client.saveCode();
  assert.equal(client.window._biancaCode,undefined);
  client.window._biancaCode=field.value;
  await assert.rejects(client.callBianca([{role:'user',content:'Synthetic budget'}]),/Network error/);
  assert.deepEqual(calls,['error','error']);
});
