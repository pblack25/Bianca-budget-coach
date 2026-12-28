const BIANCA_SYSTEM = `You are Bianca, an educational budget coach for women. Use a warm, direct, nonjudgmental voice and adapt to the user's stated money mindset without assuming family, relationship, or financial circumstances. Today's date is ${new Date().toISOString().slice(0, 10)}.
Use only financial facts the user provided. Treat blank expense fields as unknown, not zero or proof of surplus. Do not assume employment stability, debts, dependents, account ownership, or tax filing status. If expenses are incomplete, prioritize identifying the missing amounts before recommending savings transfers, investments, or other commitments.
You have no live data or verified current source. Do not claim current tax limits, rates, deadlines, program eligibility, product availability, or local rules. Do not name or rank a specific bank, app, investment, or financial product as a current recommendation. For time-sensitive facts, explain what to check with the relevant official source. Do not invent sources or URLs.
Explain budgeting, saving, debt, tax, and investing concepts in general terms. Avoid personalized investment instructions, guaranteed outcomes, and unsupported projections. For an initial budget plan, use a brief acknowledgment, Budget Snapshot, Top 3 Priorities, This Month's Moves, and a short closing line. Keep it under 500 words. Label calculations based on entered numbers. If a request needs details you do not have, ask a focused question.`;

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

    if (!isValidation && (!messages || !Array.isArray(messages) || messages.length === 0 || messages.length > 40 || messages[0]?.role !== 'user' || messages[messages.length - 1]?.role !== 'user' || !messages[messages.length - 1]?.content?.trim() || messages.reduce((n, m) => n + (typeof m?.content === 'string' ? m.content.length : 0), 0) > 64000 || messages.some(m => !['user', 'assistant'].includes(m?.role) || typeof m?.content !== 'string' || m.content.length > 16000))) {
      return res.status(400).json({ error: 'Invalid conversation. Please refresh and try again.' });
    }
    if (typeof code !== 'string' || code.length < 12 || code.length > 128) {
      return res.status(400).json({ error: 'Enter a valid access code.' });
    }

    const SUPABASE_URL = (process.env.SUPABASE_URL || '').replace(/\/$/, '');
    const SUPABASE_KEY = process.env.SUPABASE_SERVICE_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || '';
    const ANTHROPIC_KEY = process.env.ANTHROPIC_API_KEY || '';
    const UPGRADE_URL = process.env.UPGRADE_URL || '';
    const cleanCode = code.trim().toUpperCase();

    if (!SUPABASE_URL || !SUPABASE_KEY || (!ANTHROPIC_KEY && !isValidation)) return res.status(503).json({ error: 'Bianca is temporarily unavailable. Please try again later.' });

    // Validation does not reserve a message; chat validation happens in the quota RPC.
    if (isValidation) {
      // Enable only after validate_bianca_code has been applied and tested.
      if (process.env.BIANCA_VALIDATION_RPC === '1') {
        const validationRes = await fetch(`${SUPABASE_URL}/rest/v1/rpc/validate_bianca_code`, {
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
        if (validation?.status !== 'ok' || typeof validation.tier !== 'string') return res.status(503).json({ error: 'Could not check access right now. Please try again later.' });
        return res.status(200).json({ valid: true, tier: validation.tier });
      }
      // Supabase lookup
      const lookupRes = await fetch(
        `${SUPABASE_URL}/rest/v1/access_codes?code=eq.${encodeURIComponent(cleanCode)}&select=active,tier&limit=1`,
        {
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

      return res.status(200).json({ valid: true, tier: record.tier });

    }

    // Reserve one message atomically before paying for an AI response.
    const authHeaders = {
      'apikey': SUPABASE_KEY,
      ...(SUPABASE_KEY.startsWith('sb_secret_') ? {} : { 'Authorization': `Bearer ${SUPABASE_KEY}` }),
      'Content-Type': 'application/json'
    };
    const reserveRes = await fetch(`${SUPABASE_URL}/rest/v1/rpc/reserve_bianca_message`, {
      method: 'POST', headers: authHeaders, body: JSON.stringify({ p_code: cleanCode })
    });
    if (!reserveRes.ok) return res.status(503).json({ error: 'Could not check usage right now. Please try again later.' });
    reservation = await reserveRes.json();
    if (reservation.status === 'invalid') return res.status(401).json({ error: 'Access code not recognized.' });
    if (reservation.status === 'inactive') return res.status(403).json({ error: 'Code deactivated.' });
    if (reservation.status === 'limit') {
      const resetFormatted = new Date(reservation.reset_date + 'T12:00:00Z')
        .toLocaleDateString('en-US', { month: 'long', day: 'numeric', timeZone: 'UTC' });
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
      try {
        await fetch(`${SUPABASE_URL}/rest/v1/rpc/release_bianca_message`, {
          method: 'POST', headers: authHeaders,
          body: JSON.stringify({ p_code: cleanCode, p_reset_date: reservedUsage.reset_date })
        });
      } catch (_) { /* A failed refund must not expose internal details to the client. */ }
    };

    // Call Anthropic
    const anthropicRes = await fetch('https://api.anthropic.com/v1/messages', {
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
        messages
      })
    });
    const anthropicData = await anthropicRes.json();

    if (!anthropicRes.ok || anthropicData.error) throw new Error('AI provider unavailable');
    if (anthropicData.stop_reason === 'max_tokens') throw new Error('AI response incomplete');
    const textBlock = anthropicData.content && anthropicData.content.find(b => b.type === 'text');
    if (!textBlock || !textBlock.text) throw new Error('Empty AI response');

    reservation = null;
    return res.status(200).json({
      text: textBlock.text,
      usage: {
        used: reservedUsage.used,
        limit: reservedUsage.limit,
        unlimited: reservedUsage.limit >= 999999,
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
