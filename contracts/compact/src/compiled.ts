import { existsSync } from 'node:fs';
import { describe, it } from 'vitest';

// For the tests: the compiled contract (`npm run compact:compile`) is
// git-ignored, so a fresh checkout doesn't have it.

/** True once `npm run compact:compile` (with or without --skip-zk) has run. */
export const compiled = existsSync(new URL('../managed/collector/contract/index.js', import.meta.url));

/**
 * `describe`, or without the compiled contract, a skipped placeholder. Vitest
 * runs a skipped suite's body to collect its tests, and these bodies import
 * the compiled output, so `describe.skipIf` alone fails the whole file.
 */
export function describeCompiled(name: string, body: () => void | Promise<void>): void {
  if (compiled) {
    describe(name, body);
    return;
  }
  describe.skip(name, () => {
    it('needs `npm run compact:compile -- --skip-zk` first', () => {});
  });
}
