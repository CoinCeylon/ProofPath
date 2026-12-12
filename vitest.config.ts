import { defineConfig } from 'vitest/config';

// The emulator seal tests take 4-5 s each on their own, right at vitest's
// 5 s default, so a full run on battery or under load timed out at random.
export default defineConfig({
  test: {
    testTimeout: 30_000,
  },
});
