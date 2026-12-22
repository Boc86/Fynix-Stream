import { execSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Idempotent: runs in postinstall and before `make`. The vendored stream-api must ship
// with node_modules so the app NEVER installs deps at runtime (Fynix Hub lesson #1).
const dir = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  'vendor',
  'vyla-api-source',
);
const sdk = path.join(dir, 'node_modules', '@vyla-entertainment', 'sdk');
if (!existsSync(sdk)) {
  console.log('[prepare-vyla] installing vendored deps (one-time, dev/build only)…');
  execSync('npm ci --omit=dev || npm install --omit=dev', { cwd: dir, stdio: 'inherit' });
} else {
  console.log('[prepare-vyla] deps present, skipping');
}