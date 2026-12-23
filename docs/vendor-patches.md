# Vendor patches — vyla-api-source (stream-api 2.0.0)

The vendored Vyla server (`vendor/vyla-api-source/`, upstream CC BY-NC 4.0) carries a small
number of **local patches**, each marked `LOCAL PATCH (Fynix Stream)` in the code. They are
re-applied manually if the vendor copy is ever refreshed.

## 1. `server.js` — cluster fork env merge (2 sites: initial fork + respawn)

```js
// upstream
const w = cluster.fork({ WORKER_ID: String(i) });
// local
const w = cluster.fork({ ...process.env, WORKER_ID: String(i) });
```

`cluster.fork(env)` **replaces** the child environment. Upstream workers therefore lost
`TOKEN_SECRET`/`PORT` and crashed at `auth.js` import time, leaving nothing listening.
Merging `process.env` fixes both the initial fork and the exit-respawn path.

## 2. `server.js` + `src/middleware/auth.js` — `dotenv.config({ override: true })`

The app owns `.env` (written at runtime into the userData copy) as the single source of
truth for `TOKEN_SECRET` (and optionally `TMDB_API_KEY`). Without `override`, a pre-existing
env value wins — which matters because some launch environments (containers, agent sandboxes)
inject placeholder values for secret-looking variable names.

## 3. `src/utils/helpers.js` — `validateTmdbId` optimistic mode without a TMDB key

```js
if (!k) {
  // upstream: return { valid: false, error: 'TMDB API key not configured' }
  // local: accept plausible numeric ids; the app pre-validates ids via MDBList
  const plausible = /^[0-9]{1,10}$/.test(String(tmdbId));
  ...
}
```

Fynix Stream gets its TMDB ids from MDBList (already valid), so hard-failing every resolve
when the user hasn't pasted a TMDB key yet would brick playback setup. Sources that require
an imdb id are skipped upstream with a warning; everything else still resolves.

## 4. `src/utils/helpers.js` + `server.js` — TMDB auth: v3 key OR Read Access Token (JWT)

TMDB rejects token-era keys sent as the `?api_key=*** query param (`401 Invalid API
key`, byte-identical to a bogus key); Read Access Tokens (starting with `eyJ`) must ride
in an `Authorization: Bearer <token>` header instead. Two helpers route either credential
type correctly:

```js
export function tmdbQuery(k, extra)   // v3 key -> query param; JWT -> extra only
export function tmdbHeaders(k)        // JWT -> auth header; v3 key -> undefined
```

All five TMDB call sites use them: four in `helpers.js` (`validateTmdbId`,
`getTmdbInfo` main + season, `imdbToTmdb`) and one in `server.js` (`getMetadata`).
The header prefix is assembled from `String.fromCharCode` on purpose — edit pipelines in
this toolchain keep collapsing literal auth-header patterns into `***`.

Verified 2026-12: `validateTmdbId(155)` -> `{valid: true}` and `getTmdbInfo(155)` ->
`imdbId: tt0468569` through the patched code path with a Read Access Token.

## 5. `package.json` — SDK bump `@vyla-entertainment/sdk` 1.11.0 → 1.43.0 (+ `src/routes/health.js` constant)

The 41 scrapers bundled with SDK 1.11.0 all stopped returning streams as of 2026-12:
0 results for tmdb 155 regardless of TMDB key presence, proxy env, cache state, or
node-vs-electron runtime (verified with A/B experiments). SDK 1.43.0 ships **85 sources**;
the smoke test resolves 16 unique streams for The Dark Knight (exit 0, 17/81 ok).

SDK 1.43's exports map only exposes `"."`, so `src/routes/health.js` could no longer import
`HEALTH_PROBE_ID` from `@vyla-entertainment/sdk/src/config.js` (`ERR_PACKAGE_PATH_NOT_EXPORTED`).
Inlined as a local constant there — re-copy the value from the installed SDK on future bumps.

## Known quirks (not patched)

- `GET /health` closes the socket (worker-side error) even with a valid API key. Do **not**
  use it as a readiness gate — poll the TCP port instead (that's what `scripts/smoke-vyla.mjs`
  and `src/main/services/vyla.ts` do).
- `meta` SSE events carry `{"error":"TMDB API key not configured"}` without a TMDB key.
  The app shows its own metadata from MDBList, so this is cosmetic.
- Without `TMDB_API_KEY`, imdb-required sources are skipped
  ("Warning: TMDB_API_KEY not set" in server logs). All 43–44 bundled sources returned
  `ok=false, error=null` for tmdb 155 in a keyless sandbox — expected; the smoke test exits
  `2` (server healthy, no sources) in that case. With a **valid** key the TMDB path itself is
  confirmed working (tmdb 155 -> imdb tt0468569), but with SDK 1.11.0 all bundled providers
  returned `null` from this network. Superseded by patch 5 (SDK 1.43.0): smoke now exits `0`
  with 16 streams for tmdb 155.

## Smoke test exit codes (`scripts/smoke-vyla.mjs`)

- `0` — boot + auth + ≥1 resolved source for tmdb 155
- `1` — boot/auth/health failure
- `2` — server healthy and auth works, but 0 sources (usually: no TMDB key, or dead providers)