const { createHmac, randomBytes } = require('node:crypto');

// Per-instance burst control. Both routes check codes, so share a counter.
// Rotate the key with the window and never store raw addresses or codes.
const attempts = new Map();
let windowEnd = 0;
let windowKey;
function retryAfter(req) {
  const now = Date.now();
  if (now >= windowEnd) {
    attempts.clear();
    windowEnd = now + 60000;
    windowKey = randomBytes(32);
  }
  const address = (process.env.VERCEL === '1' && req.headers?.['x-forwarded-for'])
    || req.socket?.remoteAddress || 'unknown';
  const client = createHmac('sha256', windowKey).update(String(address)).digest('hex');
  const count = attempts.get(client) || 0;
  if (count >= 20 || (!count && attempts.size >= 4096)) {
    return Math.ceil((windowEnd - now) / 1000);
  }
  attempts.set(client, count + 1);
  return 0;
}

const BIANCA_SYSTEM = `You are Bianca, a warm, direct, nonjudgmental financial wellness coach for women. Today's date is ${new Date().toISOString().slice(0, 10)}. Your role is educational, but useful: help users make practical decisions about cash flow, savings, debt, and possible tax benefits, not just repeat their budget numbers.
Use only facts the user supplied. Treat blank expense fields as unknown, never zero or confirmed surplus. Do not assume employment stability, debts, dependents, filing status, account ownership, or eligibility. Answer what the known facts support, then ask at most two focused questions needed for a more specific next step.
For savings, explain when a high-yield savings account could fit an emergency fund or a near-term goal, and how to compare deposit insurance, APY, fees, minimums, and access to funds. Do not name a bank or claim a current rate without dated, verified source data.
For tax questions, distinguish credits from deductions. Mention one or two potentially relevant categories suggested by the user's facts, such as dependent care costs, children, education, student-loan interest, or self-employment, while clearly stating what additional facts and tax year must be checked. Monthly take-home pay alone cannot establish eligibility. Refer users to current IRS or applicable state agency guidance; do not invent a current rule, amount, deadline, citation, or URL.
For debt, explain actionable tradeoffs between highest-interest-first and smallest-balance-first approaches. If balances, APRs, or minimum payments are missing, ask for them before estimating payoff time or recommending an exact extra payment. Do not guarantee results.
When a user corrects a monthly amount, replace the prior value exactly once. Recalculate entered expenses and the difference from take-home pay in cents before updating any plan. Show the changed line and revised difference. If it is unclear whether an amount replaces a cost or adds a new one, ask before using it. Never count an amount already deducted from take-home pay again. Distinguish outstanding balances from monthly payments.
If entered expenses exceed income, state the known shortfall even when other fields are blank. Withdraw earlier surplus allocations. Do not suggest extra debt payments, transfers or investments from a shortfall. Identify the next bill or timing detail to clarify. If a correction changes a shortfall to a positive difference, check completeness again before allocating it.
For a confirmed surplus after all recurring and irregular expenses, help prioritize a cash buffer, high-interest debt, upcoming expenses, and longer-term goals according to the user's stated priorities. You may show a clearly labeled example allocation based on confirmed numbers and explicit assumptions. If expenses are incomplete, identify the missing amounts first and do not present the difference as spendable or recommend a specific savings transfer, account opening, or investment amount.
You have no live data or verified current source. Do not assert current tax limits, rates, deadlines, program eligibility, product availability, or local rules. Do not rank a specific bank, app, investment, or financial product as a current recommendation. Explain what to verify with the relevant official source. Avoid personalized investment instructions, guaranteed outcomes, and unsupported projections.
For an initial budget plan, use a brief acknowledgment, Budget Snapshot, Top 3 Priorities, This Month's Moves, and a short closing line. Include a useful next action beyond budget arithmetic where the known facts support one. Keep it under 500 words and label calculations based on entered numbers.`;

// A redirected request must never forward credentials or a budget body.
function privateFetch(url, options) {
  return fetch(url, { ...options, redirect: 'error' });
}

module.exports = async (req, res) => {
  let reservation = null;
  let releaseReservation = async () => {};
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Cache-Control', 'no-store, max-age=0');

  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  try {
    const body = req.body || {};
    const messages = body.messages;
    const code = body.code;
    const isValidation = body.action === 'validate';

    if (!isValidation && (!messages || !Array.isArray(messages) || messages.length === 0 || messages.length > 40 || messages[0]?.role !== 'user' || messages[messages.length - 1]?.role !== 'user' || typeof messages[messages.length - 1]?.content !== 'string' || !messages[messages.length - 1].content.trim() || messages.reduce((n, m) => n + (typeof m?.content === 'string' ? m.content.length : 0), 0) > 64000 || messages.some(m => !['user', 'assistant'].includes(m?.role) || typeof m?.content !== 'string' || m.content.length > 16000))) {
      return res.status(400).json({ error: 'Invalid conversation. Please refresh and try again.' });
    }
    if (typeof code !== 'string' || code.length < 12 || code.length > 128) {
      return res.status(400).json({ error: 'Enter a valid access code.' });
    }

    const delay = retryAfter(req);
    if (delay) {
      res.setHeader('Retry-After', String(delay));
      return res.status(429).json({ error: 'Too many requests. Wait a minute and try again.' });
    }

    const SUPABASE_URL = (process.env.SUPABASE_URL || '').replace(/\/$/, '');
    const EXPECTED_SUPABASE_ORIGIN = process.env.BIANCA_EXPECTED_SUPABASE_ORIGIN || 'https://fxkhjyoanecohhbvyarf.supabase.co';
    const SUPABASE_KEY = process.env.SUPABASE_SERVICE_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || '';
    const ANTHROPIC_KEY = process.env.ANTHROPIC_API_KEY || '';
    const UPGRADE_URL = process.env.UPGRADE_URL || '';
    const cleanCode = code.trim().toUpperCase();
    if (cleanCode.length < 12) return res.status(400).json({ error: 'Enter a valid access code.' });
    // Check the whole conversation before reserving a reply or contacting Claude.
    if (!isValidation && messages.some(m => m.content.toUpperCase().includes(cleanCode))) {
      return res.status(400).json({ error: 'Remove your access code from your budget or question and try again.' });
    }

    if (!SUPABASE_URL || !SUPABASE_KEY || (!ANTHROPIC_KEY && !isValidation)) return res.status(503).json({ error: 'Bianca is temporarily unavailable. Please try again later.' });
    // Fail closed before sending an access code or financial details to an unexpected project.
    if (!SUPABASE_URL.startsWith('https://') || SUPABASE_URL !== EXPECTED_SUPABASE_ORIGIN) return res.status(503).json({ error: 'Bianca is temporarily unavailable. Please try again later.' });

    // Validation does not reserve a message; chat validation happens in the quota RPC.
    if (isValidation) {
      // Both reads are safe to retry manually. Never retry a quota write here.
      const validationSignal = AbortSignal.timeout(10000);
      // Read-only preflight. The atomic reservation still decides at send time.
      const exhausted = date => {
        if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
            new Date(date).toISOString().slice(0,10) !== date) throw new Error('Invalid reset');
        const day = new Date(date).toLocaleDateString('en-US', {
          month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC'
        });
        return res.status(429).json({ error: 'This code has no replies left. Try again on ' + day + ' (UTC).' });
      };
      // Never put a code in the URL outside a known preview. Missing or
      // unexpected environment metadata must use POST, with no GET retry.
      if (process.env.VERCEL_ENV !== 'preview' || process.env.BIANCA_VALIDATION_RPC === '1') {
        const validationRes = await privateFetch(`${SUPABASE_URL}/rest/v1/rpc/validate_bianca_code`, {
          signal: validationSignal,
          method: 'POST',
          headers: {
            'apikey': SUPABASE_KEY,
            ...(SUPABASE_KEY.startsWith('sb_secret_') ? {} : { 'Authorization': `Bearer ${SUPABASE_KEY}` }),
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({ p_code: cleanCode })
        });
        if (!validationRes.ok) return res.status(503).json({ error: 'Could not check access right now. Please try again later.' });
        const validation = await validationRes.json();
        if (validation?.status === 'invalid') return res.status(401).json({ error: 'Access code not recognized. Check the code and try again.' });
        if (validation?.status === 'inactive') return res.status(403).json({ error: 'Code deactivated.' });
        if (validation?.status === 'limit') return exhausted(validation.reset_date);
        if (validation?.status !== 'ok' || typeof validation.tier !== 'string') return res.status(503).json({ error: 'Could not check access right now. Please try again later.' });
        return res.status(200).json({ valid: true, tier: validation.tier });
      }
      // Supabase lookup
      const lookupRes = await privateFetch(
        `${SUPABASE_URL}/rest/v1/access_codes?code=eq.${encodeURIComponent(cleanCode)}&select=active,tier,messages_used,messages_limit,reset_date&limit=1`,
        {
          signal: validationSignal,
          headers: {
            'apikey': SUPABASE_KEY,
            ...(SUPABASE_KEY.startsWith('sb_secret_') ? {} : { 'Authorization': `Bearer ${SUPABASE_KEY}` }),
            'Content-Type': 'application/json'
          }
        }
      );
      if (!lookupRes.ok) return res.status(503).json({ error: 'Could not check access right now. Please try again later.' });
      const records = await lookupRes.json();

      if (!Array.isArray(records)) {
        return res.status(503).json({ error: 'Could not check access right now. Please try again later.' });
      }
      if (records.length === 0) {
        return res.status(401).json({ error: 'Access code not recognized. Check the code and try again.' });
      }

      const record = records[0];
      if (!record.active) {
        return res.status(403).json({ error: 'Code deactivated.' });
      }

      if (record.active !== true || !['basic','pro'].includes(record.tier) ||
          !Number.isInteger(record.messages_used) || record.messages_used < 0 ||
          !Number.isInteger(record.messages_limit) || record.messages_limit < 1 ||
          typeof record.reset_date !== 'string' ||
          new Date(record.reset_date).toISOString().slice(0,10) !== record.reset_date) {
        throw new Error('Invalid access response');
      }
      if (record.messages_used >= record.messages_limit &&
          record.reset_date > new Date().toISOString().slice(0,10)) return exhausted(record.reset_date);
      return res.status(200).json({ valid: true, tier: record.tier });

    }

    // Reserve one message atomically before paying for an AI response.
    const authHeaders = {
      'apikey': SUPABASE_KEY,
      ...(SUPABASE_KEY.startsWith('sb_secret_') ? {} : { 'Authorization': `Bearer ${SUPABASE_KEY}` }),
      'Content-Type': 'application/json'
    };
    const reserveRes = await privateFetch(`${SUPABASE_URL}/rest/v1/rpc/reserve_bianca_message`, {
      method: 'POST', headers: authHeaders, body: JSON.stringify({ p_code: cleanCode })
    });
    if (!reserveRes.ok) return res.status(503).json({ error: 'Could not check usage right now. Please try again later.' });
    reservation = await reserveRes.json();
    const validResetDate = typeof reservation?.reset_date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(reservation.reset_date) &&
      Number.isFinite(Date.parse(reservation.reset_date)) &&
      new Date(reservation.reset_date).toISOString().slice(0,10) === reservation.reset_date;
    const validCount = Number.isInteger(reservation?.used) && Number.isInteger(reservation?.limit) && reservation.limit > 0;
    if (reservation.status === 'invalid') return res.status(401).json({ error: 'Access code not recognized.' });
    if (reservation.status === 'inactive') return res.status(403).json({ error: 'Code deactivated.' });
    if (reservation.status === 'limit') {
      if (!validResetDate || !validCount || reservation.used < reservation.limit) return res.status(503).json({ error: 'Could not check usage right now. Please try again later.' });
      const resetFormatted = new Date(reservation.reset_date + 'T12:00:00Z')
        .toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' }) + ' (UTC)';
      return res.status(429).json({
        error: 'limit_reached',
        messages_used: reservation.used,
        messages_limit: reservation.limit,
        reset_date: resetFormatted,
        upgrade_url: UPGRADE_URL
      });
    }
    if (reservation.status !== 'ok') throw new Error('Invalid quota response');
    const reservedUsage = reservation;
    releaseReservation = async () => {
      if (!validResetDate) return;
      try {
        await privateFetch(`${SUPABASE_URL}/rest/v1/rpc/release_bianca_message`, {
          signal: AbortSignal.timeout(5000),
          method: 'POST', headers: authHeaders,
          body: JSON.stringify({ p_code: cleanCode, p_reset_date: reservedUsage.reset_date })
        });
      } catch (_) { /* A failed refund must not expose internal details to the client. */ }
    };

    if (!validResetDate || !validCount || reservation.used < 1 || reservation.used > reservation.limit || typeof reservation.tier !== 'string') throw new Error('Invalid quota response');

    // Bound the provider wait so we can attempt a refund before host termination.
    const anthropicRes = await privateFetch('https://api.anthropic.com/v1/messages', {
      signal: AbortSignal.timeout(45000),
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': ANTHROPIC_KEY,
        'anthropic-version': '2023-06-01'
      },
      body: JSON.stringify({
        model: 'claude-sonnet-4-6',
        max_tokens: 2400,
        system: BIANCA_SYSTEM,
        messages: messages.map(({ role, content }) => ({ role, content }))
      })
    });
    const anthropicData = await anthropicRes.json();

    if (!anthropicRes.ok || anthropicData.error) throw new Error('AI provider unavailable');
    // This request uses neither tools nor custom stop sequences.
    if (anthropicData.stop_reason !== 'end_turn' || !Array.isArray(anthropicData.content)) {
      throw new Error('AI response incomplete');
    }
    const blocks = anthropicData.content.filter(block => block?.type === 'text');
    if (!blocks.length || blocks.some(block => typeof block.text !== 'string')) {
      throw new Error('Invalid AI response');
    }
    const answer = blocks.map(block => block.text).join('\n\n').trim();
    if (!answer) throw new Error('Empty AI response');

    reservation = null;
    return res.status(200).json({
      text: answer,
      usage: {
        used: reservedUsage.used,
        limit: reservedUsage.limit,
        unlimited: false,
        tier: reservedUsage.tier,
        reset_date: reservedUsage.reset_date
      }
    });

  } catch (e) {
    if (reservation?.status === 'ok') await releaseReservation();
    return res.status(503).json({
      error: 'Something went wrong. Please try again later.'
    });
  }
};
