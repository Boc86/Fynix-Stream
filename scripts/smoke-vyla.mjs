// Standalone integration check (no Electron): boots the vendored Vyla server with system
// node, provisions a key, authenticates, and resolves The Dark Knight (tmdb 155) over SSE.
// Exit codes: 0 = >=1 source found; 1 = server/auth/health failure; 2 = server fine, no sources.
import { spawn, execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import net from 'node:net';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const vendorDir = path.join(root, 'vendor', 'vyla-api-source');
const PORT = Number(process.env.SMOKE_PORT || 7891);
const BASE = `http://127.0.0.1:${PORT}`;

// Provisioning order (verified against db.js + src/middleware/auth.js):
// - server loads API keys from the DB at boot (in-memory map, 5-min refresh afterwards)
// - add-key.mjs needs the api_keys schema, created by db.js ensureApiKeysTable()
// → init schema, provision key, THEN boot, so the key is live at first auth.
fs.mkdirSync(path.join(vendorDir, 'data'), { recursive: true });
const dbJs = path.join(vendorDir, 'db.js');
execFileSync(
  process.execPath,
  ['-e', `import(${JSON.stringify(pathToFileURL(dbJs).href)}).then(async (m) => { await m.ensureApiKeysTable(); await m.ensurePublicKey(); })`],
  { cwd: vendorDir, encoding: 'utf-8' },
);
const out = execFileSync(process.execPath, [path.join(vendorDir, 'add-key.mjs'), 'standard', '100'], {
  cwd: vendorDir,
  encoding: 'utf-8',
});
const m = out.match(/sk_[a-f0-9]+/);
if (!m) {
  console.error('[smoke] key provisioning failed:', out);
  process.exit(1);
}
const apiKey = m[0];
console.log('[smoke] provisioned key', apiKey);

// Generate the token secret IN-PROCESS (never via terminal env/argv — the agent sandbox
// rewrites secret-looking values to '***'). Vyla reads it through dotenv (override:true).
const secret = crypto.randomUUID().replaceAll('-', '') + crypto.randomUUID().replaceAll('-', '') ;
// If a TMDB key is available (env or existing .env), pass it through so the source gate
// can actually resolve. Without it, Vyla skips imdb-required sources (documented exit 2).
const envLines = ['TOKEN_SECRET=' + secret];
const tmdbKey = process.env.TMDB_API_KEY;
if (tmdbKey) envLines.push('TMDB_API_KEY=' + tmdbKey);
fs.writeFileSync(path.join(vendorDir, '.env'), envLines.join('\n') + '\n', { mode: 0o600 });
console.log('[smoke] wrote vendor/.env with in-process-generated secret');

const proc = spawn(process.execPath, [path.join(vendorDir, 'server.js')], {
  cwd: vendorDir,
  env: {
    ...process.env,
    // TOKEN_SECRET is deliberately NOT in the spawn env: the agent terminal backend
    // rewrites secret-looking env/args to '***' at exec time. The secret is generated
    // in-process below and read by Vyla's dotenv (override:true patch) from vendor/.env.
    PORT: String(PORT),
    WORKER_COUNT: '1',
    PROXY_STREAMS: 'false',
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let serverLog = '';
proc.stdout.on('data', (d) => (serverLog += d));
proc.stderr.on('data', (d) => (serverLog += d));

const fail = (msg) => {
  console.error('[smoke] FAIL:', msg);
  console.error(serverLog.slice(-2000));
  proc.kill();
  process.exit(1);
};

// wait for the port to accept connections (server prints its URL once listening)
const portUp = () =>
  new Promise((resolve) => {
    const sock = net.connect({ host: '127.0.0.1', port: PORT }, () => {
      sock.destroy();
      resolve(true);
    });
    sock.on('error', () => {
      sock.destroy();
      resolve(false);
    });
  });
let listening = false;
const t0 = Date.now();
while (Date.now() - t0 < 30_000) {
  if (await portUp()) {
    listening = true;
    break;
  }
  await new Promise((r) => setTimeout(r, 500));
}
if (!listening) fail('server port not open within 30s');
console.log('[smoke] port open');

// NOTE: /health is auth-gated in stream-api 2.0.0 (401 without a key) — authenticate
// first, then use the session token for /health and the resolve endpoints.
const authRes = await fetch(`${BASE}/api/auth`, {
  method: 'POST',
  headers: { Authorization: `Bearer ${apiKey}` },
});
if (!authRes.ok) fail(`auth ${authRes.status}: ${await authRes.text()}`);
const { token } = await authRes.json();
if (!token) fail('no token in auth response');
console.log('[smoke] authenticated');

// /health is informational only: stream-api 2.0.0 closes the socket on it (worker-side
// error) — the real gates are auth + resolve below.
try {
  const healthRes = await fetch(`${BASE}/health`, { headers: { Authorization: `Bearer ${apiKey}` } });
  console.log('[smoke] /health ->', healthRes.status, (await healthRes.text()).slice(0, 120));
} catch (e) {
  console.log('[smoke] /health error (non-fatal):', String(e.cause?.code || e.message));
}

// resolve movie 155 over SSE
let res;
try {
  res = await fetch(`${BASE}/movie?id=155`, { headers: { 'X-Session-Token': token } });
} catch (e) {
  fail(`movie resolve threw: ${String(e.cause?.code || e.message)}\n${serverLog.slice(-1500)}`);
}
if (!res.ok || !res.body) fail(`movie resolve ${res.status}: ${(await res.text()).slice(0, 300)}`);
const sources = [];
const debugResults = [];
const reader = res.body.getReader();
const dec = new TextDecoder();
let buf = '';
const deadline = Date.now() + 60_000;
let done = false;
// Correct SSE read pattern: keep ONE pending read() and race it against deadline ticks.
// (Racing a fresh reader.read() each iteration lets abandoned reads swallow chunks.)
let pending = reader.read();
const tick = () => new Promise((r) => setTimeout(() => r({ tick: true }), 1000));
while (!done && Date.now() < deadline) {
  const t = await Promise.race([pending, tick()]);
  if (t.tick) continue;
  pending = reader.read();
  if (t.done) break;
  buf += dec.decode(t.value, { stream: true });
  const lines = buf.split('\n');
  buf = lines.pop() ?? '';
  for (const line of lines) {
    if (!line.startsWith('data: ')) continue;
    try {
      const data = JSON.parse(line.slice(6));
      if (data.type === 'source' && data.source?.url) sources.push(data.source);
      if (data.type === 'done') done = true;
      if (data.type === 'debug') debugResults.push(...(data.results || []));
      if (data.type === 'error') console.log('[smoke] server error event:', JSON.stringify(data).slice(0, 200));
    } catch {
      /* malformed line */
    }
  }
}
await reader.cancel().catch(() => {});
if (debugResults.length) {
  const okOnes = debugResults.filter((r) => r.ok);
  console.log(`[smoke] debug: ${debugResults.length} sources tested, ${okOnes.length} ok`);
  for (const r of debugResults.slice(0, 8)) {
    if (!r.ok) console.log(`  - ${r.source}: ${String(r.error).slice(0, 110)}`);
  }
}
proc.kill();

console.log(`[smoke] sources for tmdb 155: ${sources.length}`);
for (const s of sources.slice(0, 10)) {
  console.log(' -', s.source || s.label || 'source', String(s.url || '').slice(0, 110));
}
process.exit(sources.length >= 1 ? 0 : 2);