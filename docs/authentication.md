# Auth0 authentication foundation

Implemented on `feature/auth0-authentication`. No deployment, administrator creation, or remote database migration is part of this change.

## Files and architecture

- `packages/shared/src/auth.ts`: RS256 JWT verification using cached issuer JWKS, exact issuer/audience, required subject/expiration/issued-at and expiration checks; missing configuration fails closed.
- `apps/api/src/auth.ts`, `app.ts`, `server.ts`: independent verification, provisioning, `/api/me`, inactive-account enforcement, and database role middleware. Content writes accept an authenticated database ADMIN or the existing internal admin key (plus the service key). `requireRole` supports STUDENT, CONTENT_EDITOR and ADMIN; content editor access is reserved for future scoped routes.
- `apps/api/src/routes/learner.ts`, `question-service.ts`: private data ownership uses the authenticated internal UUID. Anonymous user creation is removed.
- `apps/bff/src/app.ts`, `api-client.ts`, `config.ts`: verify protected requests, forward bearer tokens and the existing service key, preserve 401/403, allow Authorization only from the configured exact frontend origin. Never forward browser session/user/role headers, admin keys, cookies or client API keys.
- `apps/web/src/auth.tsx`, `main.tsx`, `api.ts`, `components/layout.tsx`, `vite.config.ts`: Auth0 provider, login, registration, loading/errors, protected study UI, application profile, logout and SDK access tokens held in memory. All API calls use the SDK token provider.
- `.env.example`, `apps/web/.env.example`, Render Blueprints and package manifests/lockfile contain configuration/dependency changes.
- API/browser/gateway and PostgreSQL integration tests cover authentication and existing study flows. Legacy study tests use explicit test-only identity injection in `tests/support/apps.ts`; security tests use signed RS256 tokens and production authentication/provisioning middleware.

## Existing migration

`apps/api/prisma/migrations/20261016010219_add_user_authentication/migration.sql` was already committed on main. It creates `UserRole` and adds nullable unique `AuthProviderId`, `Role DEFAULT STUDENT`, and `IsActive DEFAULT true` to `Users`. Existing columns, UUIDs, email uniqueness, foreign keys and data are preserved. The schema and migration were left unchanged. Tests apply the committed migrations to disposable embedded PostgreSQL and check repeated deployment. Existing remote DEV migration history has not been verified; no remote database is assumed to be DEV based only on a credential filename.

## Auth0 Dashboard: repeat separately for DEV, QA and Production

1. Use separate Auth0 tenants (recommended) and SPA applications/API identifiers for each environment. Do not reuse Production credentials or database URLs in DEV/QA.
2. Create an API using RS256. Choose a distinct identifier (audience), such as `https://api.dev.stepwise.example`. Use short access-token lifetimes appropriate to your policy. No Management API audience is used.
3. Create a **Single Page Application**, with token endpoint authentication method **None**. Enable Authorization Code grant and your intended login connections. The React SDK uses Authorization Code with PKCE. No client secret belongs in this app.
4. Set Allowed Callback URLs to the exact frontend origin (local DEV: `http://localhost:5173`), Allowed Logout URLs to that same origin, and Allowed Web Origins to that origin. Set QA/Production to their respective HTTPS static-site origins. Avoid wildcards. Silent session renewal requires browser cookies; users may need to log in again when third-party cookies or tenant sessions prevent silent renewal.
5. Enable Universal Login and self-registration on the intended connection. Enable email verification. For verified email provisioning, deploy a Post Login Action in each tenant:

```js
exports.onExecutePostLogin = async (event, api) => {
  if (event.user.email_verified === true && event.user.email) {
    api.accessToken.setCustomClaim('https://stepwise.study/email', event.user.email);
    api.accessToken.setCustomClaim('https://stepwise.study/email_verified', true);
  }
};
```

Bind this Action to the Login flow. Use only Auth0's verified user properties, never user_metadata or signup-supplied roles. Without these signed claims, provisioning uses `Student` and a deterministic reserved `@identity.invalid` placeholder, because the existing schema requires a unique non-null email. Names can be updated by a future trusted profile flow. The Action must be restricted to trusted tenant administrators.

## Environment and Render configuration

API and BFF both require:

```dotenv
AUTH0_ISSUER_BASE_URL=https://YOUR_TENANT.auth0.com/
AUTH0_AUDIENCE=YOUR_ENVIRONMENT_API_IDENTIFIER
```

The issuer includes a trailing slash and must match the login domain, including any custom domain. Both servers verify against the same environment API.

Web build variables:

```dotenv
VITE_AUTH0_DOMAIN=YOUR_TENANT.auth0.com
VITE_AUTH0_CLIENT_ID=YOUR_ENVIRONMENT_SPA_CLIENT_ID
VITE_AUTH0_AUDIENCE=YOUR_ENVIRONMENT_API_IDENTIFIER
VITE_USE_MOCK_DATA=false
```

Each Blueprint adds the two server variables to API/BFF and the three public SPA variables to web with `sync: false`. Configure them in each Render environment. Rebuild the static site after changes to VITE variables. Keep WEB_ORIGIN equal to that environment's exact frontend origin. Keep API_KEY shared only between BFF and API; API_ADMIN_KEY and database URLs belong only on API. Existing services, deployment triggers and migration workflows are preserved; Production auto-deploy stays off. No automatic Production migration was added.

## Local DEV and exact migration commands

Copy `.env.example` to `.env`, configure only DEV Neon pooled DATABASE_URL and direct DIRECT_URL plus DEV Auth0 values, and install with `npm ci`. Root Vite configuration reads public VITE values; standalone web overrides are supported in `apps/web/.env.local`.

The authentication migration already exists: after confirming that root `.env` targets DEV, inspect with:

```sh
npm exec -w @usmle/api -- tsx prisma/cli.ts migrate status
# DEV: checks/applies the existing migration; creates no new migration when schema matches.
npm run db:migrate:dev -- --name add_user_authentication
npm run dev
```

Never reset when Prisma reports drift; investigate first. The `--name` command is also the exact generation command for any environment where the schema change still needs generating; do not duplicate or edit this committed migration.

QA, with both credentials explicitly scoped to QA in the shell (these override root dotenv):

```sh
DATABASE_URL="$QA_DATABASE_URL" DIRECT_URL="$QA_DIRECT_URL" npm run db:migrate
```

Production uses the existing manually triggered workflow, after approval and merging the reviewed migration to main:

```sh
gh workflow run deploy-production-db.yml --ref main
```

The workflow checks out main, uses the protected GitHub `production` environment's DATABASE_URL and DIRECT_URL secrets, and runs `npm run db:migrate` (Prisma migrate deploy). Configure required reviewers for that GitHub environment. No QA/Production command was executed during implementation.

For DEV testing, register two users, verify email, log in, confirm `/bff/me`, submit an answer, bookmark a question, and inspect dashboard/history/performance. Log out and sign in as the second user: private data must be empty. In browser devtools, removing/corrupting Authorization should return 401; injecting x-session-id/user/role must not change ownership. A STUDENT token cannot write content. Confirm inactive users cannot load their profile. Re-run `npm run lint`, `npm run typecheck`, `npm test`, and `npm run build`.

## Restricted first administrator procedure

No administrator is created by signup or by this change. A database owner must verify the operator's Auth0 subject out of band and match it to an already provisioned, active application UUID. With explicit approval, use a restricted database console against the intended environment, in a transaction:

```sql
BEGIN;
SELECT "Id", "AuthProviderId", "Email", "Role", "IsActive"
FROM "Users" WHERE "Id" = '<verified-application-uuid>'::uuid FOR UPDATE;
-- Verify exactly one row and the exact expected subject, then:
UPDATE "Users" SET "Role" = 'ADMIN'
WHERE "Id" = '<verified-application-uuid>'::uuid
  AND "AuthProviderId" = '<verified-auth0-subject>'
  AND "IsActive" = true AND "Role" = 'STUDENT';
-- Verify exactly one update; otherwise ROLLBACK.
COMMIT;
```

Record the approval and audit the change. Do not put admin keys in the browser or create a public promotion endpoint. Existing unbound users/duplicate emails require separate identity review; never claim accounts or historical browser records just by email or a session UUID.

## Security limits and verification

JWT signatures, issuer, audience and expiration are checked independently in API and BFF. Application database roles/status are read every protected API request, so deactivation and role changes apply immediately. Valid tokens remain usable until expiration after Auth0 logout; choose short lifetimes and use application deactivation for immediate denial. Production startup requires Auth0 configuration. Health/public content still works without user login; API public reads retain the service-key requirement when configured.

Demo mode remains an explicit local fictional-data mode and does not bypass server authentication. Auth0 Dashboard configuration and a real hosted login require tenant access and must be smoke-tested after configuration. Automated tests use local signing keys rather than a live tenant. Remote DEV migration status was not checked and no live migration/data mutation was performed. Rate limiting, tenant-wide session revocation, account linking, auditing infrastructure, and an Admin UI are outside this foundation.

## Verification results

- `npm run lint`: passed.
- `npm run typecheck`: passed.
- `npm test`: passed, 71 tests across 11 files, including signed-token authentication and disposable PostgreSQL tests.
- `npm run build`: passed; Vite reports a non-blocking JavaScript chunk-size warning (approximately 538 kB uncompressed).
- `npm run db:validate`: passed.
- `git diff --check`: passed.

Auth0 implementation references: [React SDK quickstart](https://auth0.com/docs/quickstart/spa/react) and [access token configuration](https://auth0.com/docs/secure/tokens/access-tokens/get-access-tokens).

## Complete changed-file inventory

- `.env.example`
- `README.md`
- `apps/api/README.md`
- `apps/api/src/app.ts`
- `apps/api/src/auth.ts`
- `apps/api/src/question-service.ts`
- `apps/api/src/routes/learner.ts`
- `apps/api/src/server.ts`
- `apps/api/src/validation.ts`
- `apps/api/tests/authentication.test.ts`
- `apps/api/tests/database.test.ts`
- `apps/api/tests/practice.test.ts`
- `apps/bff/README.md`
- `apps/bff/src/api-client.ts`
- `apps/bff/src/app.ts`
- `apps/bff/src/config.ts`
- `apps/bff/src/validation.ts`
- `apps/bff/tests/gateway.test.ts`
- `apps/web/.env.example`
- `apps/web/README.md`
- `apps/web/package.json`
- `apps/web/src/api.ts`
- `apps/web/src/auth.tsx`
- `apps/web/src/components/layout.tsx`
- `apps/web/src/main.tsx`
- `apps/web/tests/api-client.test.ts`
- `apps/web/tests/auth.test.tsx`
- `apps/web/vite.config.ts`
- `docs/authentication.md`
- `package-lock.json`
- `packages/shared/package.json`
- `packages/shared/src/auth.ts`
- `render/render-production.yaml`
- `render/render-qa.yaml`
- `tests/integration/full-stack.test.tsx`
- `tests/support/apps.ts`
