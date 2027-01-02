const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'api', 'chat.js'), 'utf8');
const projectUrl = 'https://fxkhjyoanecohhbvyarf.supabase.co';
const code = 'SYNTHETICCODE123';
const messages = [{ role: 'user', content: 'Synthetic budget figures only' }];

async function invoke({ body = { code, messages }, method = 'POST', env = {}, Date = globalThis.Date, AbortSignal = globalThis.AbortSignal, reply } = {}) {
  const calls = [];
  const headers = {};
  let statusCode;
  let result;
  const mockFetch = async (url, options = {}) => {
    const call = { url: String(url), options };
    calls.push(call);
    return reply(call);
  };
  const sandbox = {
    AbortSignal,
    Date,
    require,
    module: { exports: {} },
    process: { env: {
      SUPABASE_URL: projectUrl,
      SUPABASE_SERVICE_KEY: 'sb_secret_synthetic',
      ANTHROPIC_API_KEY: 'synthetic',
      ...env
    } },
    fetch: mockFetch
  };
  vm.runInNewContext(source, sandbox, { filename: 'api/chat.js' });
  const res = {
    setHeader(name, value) { headers[name] = value; },
    status(value) { statusCode = value; return this; },
    json(value) { result = value; return this; },
    end() { return this; }
  };
  await sandbox.module.exports({ method, body }, res);
  return { statusCode, result, headers, calls };
}

const json = (value, ok = true) => ({ ok, json: async () => value });

test('rejects malformed content before any downstream request', async () => {
  const out = await invoke({
    body: { code, messages: [{ role: 'user', content: { invalid: true } }] },
    reply: () => { throw new Error('unexpected request'); }
  });
  assert.equal(out.statusCode, 400);
  assert.equal(out.calls.length, 0);
  assert.equal(out.headers['Cache-Control'], 'no-store, max-age=0');
});

test('blocks a wrong Supabase target before any downstream request', async () => {
  const out = await invoke({
    env: { SUPABASE_URL: 'https://wrong-project.supabase.co' },
    reply: () => { throw new Error('unexpected request'); }
  });
  assert.equal(out.statusCode, 503);
  assert.equal(out.calls.length, 0);
});

test('validates by POST RPC without putting the code in a URL when enabled', async () => {
  const out = await invoke({
    body: { action: 'validate', code },
    env: { BIANCA_VALIDATION_RPC: '1' },
    reply: call => {
      assert.equal(call.options.method, 'POST');
      assert.ok(call.url.endsWith('/rpc/validate_bianca_code'));
      assert.ok(!call.url.includes(code));
      assert.equal(JSON.parse(call.options.body).p_code, code);
      return json({ status: 'ok', tier: 'basic' });
    }
  });
  assert.equal(out.statusCode, 200);
  assert.equal(out.result.valid, true);
  assert.equal(out.result.tier, 'basic');
  assert.equal(out.calls.length, 1);
});

test('rejects invalid code through POST validation', async () => {
  const out = await invoke({
    body: { action: 'validate', code },
    env: { BIANCA_VALIDATION_RPC: '1' },
    reply: () => json({ status: 'invalid' })
  });
  assert.equal(out.statusCode, 401);
  assert.equal(out.calls.length, 1);
});

test('returns a plan after one quota reservation', async () => {
  const out = await invoke({
    reply: call => {
      if (call.url.endsWith('/rpc/reserve_bianca_message')) return json({
        status: 'ok', used: 1, limit: 5, tier: 'basic', reset_date: '2027-01-01'
      });
      if (call.url.includes('api.anthropic.com')) {
        const request = JSON.parse(call.options.body);
        assert.equal(request.messages[0].content, messages[0].content);
        return json({ stop_reason: 'end_turn', content: [{ type: 'text', text: 'Synthetic plan' }] });
      }
      throw new Error('unexpected request');
    }
  });
  assert.equal(out.statusCode, 200);
  assert.equal(out.result.text, 'Synthetic plan');
  assert.equal(out.calls.length, 2);
});

test('quota limit prevents an AI call', async () => {
  const out = await invoke({
    reply: call => {
      assert.ok(call.url.endsWith('/rpc/reserve_bianca_message'));
      return json({ status: 'limit', used: 5, limit: 5, reset_date: '2027-01-01' });
    }
  });
  assert.equal(out.statusCode, 429);
  assert.equal(out.result.error, 'limit_reached');
  assert.equal(out.calls.length, 1);
});

test('provider failure releases the reserved reply', async () => {
  const out = await invoke({
    reply: call => {
      if (call.url.endsWith('/rpc/reserve_bianca_message')) return json({
        status: 'ok', used: 1, limit: 5, tier: 'basic', reset_date: '2027-01-01'
      });
      if (call.url.includes('api.anthropic.com')) return json({ error: { type: 'synthetic' } }, false);
      if (call.url.endsWith('/rpc/release_bianca_message')) return json(true);
      throw new Error('unexpected request');
    }
  });
  assert.equal(out.statusCode, 503);
  assert.equal(out.calls.length, 3);
  assert.ok(out.calls[2].url.endsWith('/rpc/release_bianca_message'));
});

test('malformed reserved usage is refunded before any AI call', async () => {
  const out = await invoke({
    reply: call => {
      if (call.url.endsWith('/rpc/reserve_bianca_message')) return json({
        status: 'ok', used: null, limit: 5, tier: 'basic', reset_date: '2027-01-01'
      });
      if (call.url.endsWith('/rpc/release_bianca_message')) return json(true);
      throw new Error('unexpected AI request');
    }
  });
  assert.equal(out.statusCode, 503);
  assert.equal(out.calls.length, 2);
  assert.ok(out.calls[1].url.endsWith('/rpc/release_bianca_message'));
});

test('malformed limit response does not reach the AI provider', async () => {
  const out = await invoke({
    reply: call => {
      assert.ok(call.url.endsWith('/rpc/reserve_bianca_message'));
      return json({ status: 'limit', used: 5, limit: 5, reset_date: null });
    }
  });
  assert.equal(out.statusCode, 503);
  assert.equal(out.calls.length, 1);
});

for (const [reason, value] of [['max_tokens', 'Partial'], ['refusal', 'Partial'],
  ['pause_turn', 'Partial'], [null, 'Partial'], ['end_turn', '   '], ['end_turn', {}]]) {
  test('unusable reply requests one refund: ' + reason + ' / ' + typeof value +
    (typeof value === 'string' && !value.trim() ? ' blank' : ''), async () => {
    const out = await invoke({ reply: call => {
      if (call.url.endsWith('/reserve_bianca_message')) return json({
        status: 'ok', used: 2, limit: 5, tier: 'basic', reset_date: '2027-01-01'
      });
      if (call.url.includes('api.anthropic.com')) return json({
        stop_reason: reason, content: [{ type: 'text', text: value }]
      });
      return json(true);
    } });
    assert.equal(out.statusCode, 503);
    assert.equal(out.result.text, undefined);
    assert.equal(out.calls.length, 3);
    assert.ok(out.calls[2].url.endsWith('/release_bianca_message'));
    assert.deepEqual(JSON.parse(out.calls[2].options.body), { p_code: code, p_reset_date: '2027-01-01' });
  });
}

test('keeps all completed text and excludes extra client fields from Claude', async () => {
  const out = await invoke({
    body: { code, messages: [{ ...messages[0], privateNote: 'synthetic-only' }] },
    reply: call => call.url.includes('api.anthropic.com')
      ? json({ stop_reason: 'end_turn', content: [
        { type: 'text', text: 'Plan' }, { type: 'text', text: 'Assumptions' }
      ] })
      : json({ status: 'ok', used: 1, limit: 5, tier: 'basic', reset_date: '2027-01-01' })
  });
  assert.equal(out.statusCode, 200);
  assert.equal(out.result.text, 'Plan\n\nAssumptions');
  assert.deepEqual(JSON.parse(out.calls[1].options.body).messages, messages);
  assert.ok(!out.calls[1].options.body.includes(code));
});

test('a burst across validation and chat stops before quota, then recovers', async () => {
  let now = 1000;
  let requests = 0;
  const client = {
    require, AbortSignal, module: {}, Date: class extends Date { static now() { return now; } },
    process: { env: {
      VERCEL: '1', SUPABASE_URL: projectUrl, SUPABASE_SERVICE_KEY: 'synthetic',
      ANTHROPIC_API_KEY: 'synthetic', BIANCA_VALIDATION_RPC: '1'
    } },
    fetch: async () => { requests++; return json({ status: 'invalid' }); }
  };
  vm.runInNewContext(source, client);
  async function send(ip, chat) {
    const out = {};
    await client.module.exports({
      method: 'POST', headers: { 'x-forwarded-for': ip },
      body: chat ? { code, messages } : { action: 'validate', code }
    }, {
      setHeader(name, value) { out[name] = value; },
      status(status) { out.status = status; return this; },
      json(data) { out.data = data; }
    });
    return out;
  }
  const ip = '192.0.2.1';
  for (let i = 0; i < 20; i++) assert.equal((await send(ip, i % 2)).status, 401);
  for (const chat of [true, false]) {
    const blocked = await send(ip, chat);
    assert.equal(blocked.status, 429);
    assert.equal(blocked['Retry-After'], '60');
    assert.notEqual(blocked.data.error, 'limit_reached');
  }
  assert.equal(requests, 20);
  assert.equal((await send('192.0.2.2', true)).status, 401);
  now += 60000;
  assert.equal((await send(ip, false)).status, 401);
  assert.equal(requests, 22);
});

for (const rpc of ['0','1']) {
  test('exhausted code stops before intake without reserving a reply, RPC=' + rpc, async () => {
    const reset_date = '2099-01-01';
    const out = await invoke({
      body: { action: 'validate', code }, env: { VERCEL_ENV: 'preview', BIANCA_VALIDATION_RPC: rpc },
      reply: () => json(rpc === '1' ? { status: 'limit', reset_date } :
        [{ active: true, tier: 'basic', messages_used: 5, messages_limit: 5, reset_date }])
    });
    assert.equal(out.statusCode, 429);
    assert.match(out.result.error, /January 1, 2099/);
    assert.deepEqual(Object.keys(out.result), ['error']);
    assert.equal(out.calls.length, 1);
    assert.doesNotMatch(out.calls[0].url, /reserve_bianca_message/);
  });
}

test('preflight allows a stale counter on reset day and active codes below limit', async () => {
  for (const [messages_used,reset_date] of [[5,new Date().toISOString().slice(0,10)], [4,'2099-01-01']]) {
    const out = await invoke({ body: {action:'validate',code}, env: {VERCEL_ENV:'preview'},
      reply: () => json([{active:true,tier:'basic',messages_used,messages_limit:5,reset_date}]) });
    assert.equal(out.statusCode,200);
    assert.equal(out.result.valid,true);
    assert.equal(out.calls.length,1);
  }
});

test('session code in current or historical text never reaches quota or Claude', async () => {
  for (const role of ['user','assistant']) {
    const pasted = { role, content: 'My code is ' + code.toLowerCase() + '.' };
    const history = role === 'user' ? [pasted] : [...messages,pasted,...messages];
    const out = await invoke({body:{code, messages:history}});
    assert.equal(out.calls.length, 0);
    assert.equal(out.statusCode, 400);
    assert.match(out.result.error, /Remove your access code/);
    assert.ok(!JSON.stringify(out.result).toUpperCase().includes(code));
  }
});

test('production and unknown environments never fall back to URL validation', async () => {
  for (const VERCEL_ENV of ['production', undefined, 'unexpected']) {
    for (const ok of [true,false]) {
      const out = await invoke({
        body: {action:'validate',code},
        env: {VERCEL_ENV, BIANCA_VALIDATION_RPC:'0'},
        reply: () => json({status:'ok',tier:'basic'},ok)
      });
      assert.equal(out.calls.length,1);
      assert.equal(out.calls[0].url, projectUrl + '/rest/v1/rpc/validate_bianca_code');
      assert.equal(out.calls[0].options.method,'POST');
      assert.equal(out.statusCode,ok ? 200 : 503);
      assert.ok(!JSON.stringify(out.result).includes(code));
    }
  }
});

test('preview rechecks exhausted counters at midnight UTC across New Year', async () => {
  for (const [instant,expected] of [['2026-12-31T23:59:59.999Z',429],['2027-01-01T00:00:00Z',200]]) {
    const out = await invoke({
      Date: class extends Date { constructor(...args){ super(...(args.length ? args : [instant])); } },
      body:{action:'validate',code}, env:{VERCEL_ENV:'preview'},
      reply:()=>json([{active:true,tier:'basic',messages_used:5,messages_limit:5,reset_date:'2027-01-01'}])
    });
    assert.equal(out.statusCode,expected);
    assert.equal(out.calls.length,1);
  }
});

test('quota notices identify the UTC year and reject impossible calendar dates', async () => {
  for (const [reset_date,expected] of [['2028-02-29',429],['2027-02-29',503],['2027-13-01',503]]) {
    const out = await invoke({reply:()=>json({status:'limit',used:5,limit:5,reset_date})});
    assert.equal(out.statusCode,expected);
    assert.equal(out.calls.length,1);
    if(expected===429) assert.equal(out.result.reset_date,'February 29, 2028 (UTC)');
    else assert.equal(out.result.reset_date,undefined);
  }
});

test('a stalled Claude response triggers a separate bounded refund attempt', async () => {
  const controller = new AbortController();
  const deadlines = [];
  const out = await invoke({
    AbortSignal: { timeout(ms) {
      deadlines.push(ms);
      return ms === 45000 ? controller.signal : new AbortController().signal;
    }},
    reply: ({url,options}) => {
      if (url.endsWith('/reserve_bianca_message')) return json({
        status:'ok', used:1, limit:5, tier:'basic', reset_date:'2028-01-01'
      });
      if (url.includes('api.anthropic.com')) return {ok:true, json: async () => {
        controller.abort(new Error('synthetic private detail'));
        options.signal?.throwIfAborted();
        return {stop_reason:'end_turn', content:[{type:'text',text:'late reply'}]};
      }};
      return json(true);
    }
  });
  assert.equal(out.statusCode,503);
  assert.deepEqual(deadlines,[45000,5000]);
  assert.equal(out.calls.length,3);
  assert.ok(out.calls[2].url.endsWith('/rpc/release_bianca_message'));
  assert.equal(out.calls[2].options.signal.aborted,false);
  assert.doesNotMatch(JSON.stringify(out.result),/synthetic|late reply/);
});

test('stalled access checks stop without retrying, spending a reply or exposing details', async () => {
  for (const VERCEL_ENV of ['preview','production']) {
    const deadlines = [];
    const out = await invoke({
      body:{action:'validate',code}, env:{VERCEL_ENV},
      AbortSignal:{timeout(ms){
        deadlines.push(ms);
        return AbortSignal.abort(new Error('private synthetic failure'));
      }},
      reply:({options})=>{
        options.signal?.throwIfAborted();
        return json({status:'ok',tier:'basic'});
      }
    });
    assert.deepEqual(deadlines,[10000]);
    assert.equal(out.calls.length,1);
    assert.doesNotMatch(out.calls[0].url,/reserve_bianca_message|anthropic/);
    assert.equal(out.statusCode,503);
    assert.doesNotMatch(JSON.stringify(out.result),/private|synthetic/i);
  }
});

test('large finite allowances are never sold as unlimited by the API', async () => {
  for (const limit of [100,999999,1000000]) {
    const out = await invoke({reply: ({url}) => url.endsWith('/reserve_bianca_message')
      ? json({status:'ok',used:limit-1,limit,tier:'synthetic',reset_date:'2028-01-01'})
      : json({stop_reason:'end_turn',content:[{type:'text',text:'Synthetic'}]})});
    assert.equal(out.statusCode,200);
    assert.equal(out.result.usage.unlimited,false);
    assert.equal(out.result.usage.limit,limit);
  }
});

test('validation, reservation, Claude and refund requests reject redirects', async()=>{
  for(const VERCEL_ENV of ['production','preview']){
    const out=await invoke({body:{action:'validate',code},env:{VERCEL_ENV},reply:()=>json({},false)});
    assert.equal(out.calls.length,1);
    assert.equal(out.calls[0].options.redirect,'error');
  }
  const out=await invoke({reply:({url})=>{
    if(url.endsWith('/reserve_bianca_message')) return json({status:'ok',used:1,limit:5,tier:'basic',reset_date:'2028-01-01'});
    if(url.includes('api.anthropic.com')) throw new TypeError('redirect refused');
    return json(true);
  }});
  assert.equal(out.statusCode,503);
  assert.equal(out.calls.length,3);
  for(const call of out.calls) assert.equal(call.options.redirect,'error');
  assert.ok(out.calls[2].url.endsWith('/release_bianca_message'));
});

test('disposable database suite includes all migrations in order and rolls back',()=>{
  const folder=path.join(__dirname,'..','supabase','migrations');
  const suite=fs.readFileSync(path.join(__dirname,'access.sql'),'utf8');
  const includes=[...suite.matchAll(/^\\ir \.\.\/supabase\/migrations\/(\S+\.sql)$/gm)].map(m=>m[1]);
  assert.deepEqual(includes,fs.readdirSync(folder).filter(name=>name.endsWith('.sql')).sort());
  assert.match(suite,/rollback;\s*$/i);
});

test('database scripts match server RPCs and restrict execution to the service role',()=>{
  const folder=path.join(__dirname,'..','supabase','migrations');
  const sql=fs.readdirSync(folder).filter(name=>name.endsWith('.sql')).sort()
    .map(name=>fs.readFileSync(path.join(folder,name),'utf8')).join('\n').toLowerCase().replace(/\s+/g,' ');
  assert.ok(sql.includes('alter table public.access_codes enable row level security;'));
  assert.ok(sql.includes('revoke all on public.access_codes from anon, authenticated;'));
  const calls=[...source.matchAll(/\/rest\/v1\/rpc\/(\w+)/g)].map(m=>m[1]).sort();
  assert.deepEqual(calls,['release_bianca_message','reserve_bianca_message','validate_bianca_code']);
  for(const name of calls){
    const args=name==='release_bianca_message' ? 'text, date' : 'text';
    const signature='public.'+name+'('+args+')';
    const definition=sql.split('create function public.'+name+'(')[1]?.split(' as $$')[0];
    assert.ok(definition?.includes("security definer") && definition.includes("set search_path = ''"),name);
    assert.ok(sql.includes('revoke all on function '+signature+' from public, anon, authenticated;'),name);
    assert.ok(sql.includes('grant execute on function '+signature+' to service_role;'),name);
  }
});

test('a correction crossing into a deficit reaches Claude with recalculation instructions',async()=>{
  const history=[
    {role:'user',content:'Monthly take-home $3000. Entered expenses $2800 including $900 rent.'},
    {role:'assistant',content:'The entered difference is $200.'},
    {role:'user',content:'Correction: rent is $1150.25 instead of $900.'}
  ];
  const out=await invoke({body:{code,messages:history},reply:({url})=>
    url.endsWith('/reserve_bianca_message')
      ? json({status:'ok',used:2,limit:100,tier:'basic',reset_date:'2028-01-01'})
      : json({stop_reason:'end_turn',content:[{type:'text',text:'Synthetic response'}]})});
  assert.equal(out.statusCode,200);
  const request=JSON.parse(out.calls[1].options.body);
  assert.deepEqual(request.messages,history);
  assert.match(request.system,/replace the prior value exactly once/i);
  assert.match(request.system,/recalculate entered expenses/i);
  assert.match(request.system,/withdraw earlier surplus allocations/i);
  assert.match(request.system,/state the known shortfall/i);
});
