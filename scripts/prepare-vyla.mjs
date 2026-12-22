import { execSync } from 'node:child_process';
import { existsSync, cpSync, rmSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Idempotent: runs in postinstall and before `make`/`package`. Two jobs:
//  1. the vendored stream-api must ship with node_modules so the app NEVER installs
//     deps at runtime (Fynix Hub lesson #1)
//  2. stage a CLEAN copy for packaging: .vyla-stage/vyla-api-source without data/
//     (dev api_keys.db) or .env (dev TOKEN_SECRET) — no secrets ever ship.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = path.join(root, 'vendor', 'vyla-api-source');
const stage = path.join(root, '.vyla-stage', 'vyla-api-source');

const sdk = path.join(dir, 'node_modules', '@vyla-entertainment', 'sdk');
if (!existsSync(sdk)) {
  console.log('[prepare-vyla] installing vendored deps (one-time, dev/build only)…');
  execSync('npm ci --omit=dev || npm install --omit=dev', { cwd: dir, stdio: 'inherit' });
} else {
  console.log('[prepare-vyla] deps present, skipping');
}

rmSync(path.join(root, '.vyla-stage'), { recursive: true, force: true });
mkdirSync(path.join(root, '.vyla-stage'), { recursive: true });
cpSync(dir, stage, {
  recursive: true,
  filter: (src) => {
    const rel = path.relative(dir, src);
    if (!rel) return true;
    const top = rel.split(path.sep)[0];
    return top !== 'data' && top !== '.env' && !top.startsWith('.env.');
  },
});
console.log('[prepare-vyla] staged clean copy at .vyla-stage/vyla-api-source');