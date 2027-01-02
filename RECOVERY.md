# Bianca recovery preview

This branch tests the existing Bianca app against the resumed Supabase project. Do not merge until the end-to-end check and quota/security work pass.

## Preview configuration

- `SUPABASE_URL` is branch-scoped to the resumed test project.
- `SUPABASE_SERVICE_KEY` must be a secret scoped to this preview branch. Never commit or paste it.
- `ANTHROPIC_API_KEY` is supplied by Vercel's preview environment.
- Use synthetic budget inputs and disposable test codes only.

The access-code schema is tracked in `supabase/migrations`. This document intentionally contains no API keys or customer data.

## Paid access decision before sales

- The five-reply code created for founder testing is a temporary cost-capped test code, not a paid plan.
- No `pro` codes currently exist in the connected Supabase project. Each code's monthly allowance is stored in `messages_limit`; the app does not define a paid-tier default or purchase-to-code issuance flow.
- Founder requirement: a paid plan must allow materially more than five AI replies per month. Provisional planning target: 100 replies per month, pending founder review and measured usage costs. Do not advertise or issue a paid allowance until the entitlement and checkout flow are verified.
- The initial budget plan consumes one reply.

## Financial guidance acceptance check

Bianca should give practical, conditional guidance on high-yield savings accounts, possible tax benefits, confirmed surplus, and debt payoff rather than stop at budget arithmetic. The server prompt now asks for this while withholding unverified current rates, tax-year rules, and eligibility conclusions. Before marketing "current" rates or tax deductions, add a dated, maintained source workflow and review actual outputs against synthetic cases. Founder financial-content review remains required.

## Deployment configuration check

Vercel metadata currently shows `SUPABASE_SERVICE_KEY` scoped only to the recovery preview branch, while the live `main` API requires that exact name. A production-scoped `SUPABASE_SERVICE_ROLE_KEY` exists; the recovery branch API accepts either name, verified with a synthetic request. This is a likely explanation for live code-check failures, but production runtime was not exercised. The production `SUPABASE_URL` value is masked and its project target remains unverified; an unrelated public Supabase URL setting points elsewhere but is not used by `main`'s API. Do not merge or promote until the intended production target and production credentials are checked without exposing values.

The recovery API now rejects requests if `SUPABASE_URL` does not match the founder-designated project URL before sending an access code or budget text. A separately provisioned development database may set `BIANCA_EXPECTED_SUPABASE_ORIGIN` to its exact HTTPS origin. This guard prevents accidental cross-project use; it does not prove that production is configured correctly. Verify production target before any promotion.

## Isolated database verification

Run `pg_virtualenv psql -X -v ON_ERROR_STOP=1 -f test/access.sql` at the repository root on a development machine with PostgreSQL and postgresql-common. Use a disposable cluster only. The test creates stand-in roles, runs the three access migrations and checks synthetic validation, role permissions, quota limits, wrong-period refund rejection and restored usage. It rolls back on success. No hosted credentials are needed.

The recovery branch push workflow also runs this command and `node --test`. Check both steps in GitHub Actions for the exact revision. Vercel build success alone does not verify SQL. A passing local SQL test still requires preview verification of Supabase API routing and permissions before switching the validation flag.
