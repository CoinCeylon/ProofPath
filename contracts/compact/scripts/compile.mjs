// Compiles src/collector.compact into managed/collector with the pinned
// Compact toolchain. Compact runs on Linux and macOS only, so on Windows this
// runs the same command inside WSL.
//
//   npm run compact:compile              full build, with proving keys (slow)
//   npm run compact:compile -- --skip-zk  TypeScript and ZKIR only (fast)

import { spawnSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const PINNED = '0.36.1';
const project = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const extra = process.argv.slice(2).filter((a) => a === '--skip-zk');
const compile = ['compact', 'compile', `+${PINNED}`, ...extra, 'src/collector.compact', 'managed/collector'];

let result;
if (process.platform === 'win32') {
  // C:\ProofPath\contracts\compact -> /mnt/c/ProofPath/contracts/compact
  const wslPath = `/mnt/${project[0].toLowerCase()}${project.slice(2).replaceAll('\\', '/')}`;
  result = spawnSync('wsl', ['-e', 'bash', '-lc', `cd '${wslPath}' && ${compile.join(' ')}`], { stdio: 'inherit' });
} else {
  result = spawnSync(compile[0], compile.slice(1), { cwd: project, stdio: 'inherit' });
}
if (result.error) {
  console.error(`could not run compact: ${result.error.message}`);
  process.exit(1);
}
process.exit(result.status ?? 1);
