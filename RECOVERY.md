# Bianca recovery preview

This branch tests the existing Bianca app against the resumed Supabase project. Do not merge until the end-to-end check and quota/security work pass.

## Preview configuration

- `SUPABASE_URL` is branch-scoped to the resumed test project.
- `SUPABASE_SERVICE_KEY` must be a secret scoped to this preview branch. Never commit or paste it.
- `ANTHROPIC_API_KEY` is supplied by Vercel's preview environment.
- Use synthetic budget inputs and disposable test codes only.

The access-code schema is tracked in `supabase/migrations`. This document intentionally contains no API keys or customer data.
