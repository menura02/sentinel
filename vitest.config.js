import { defineConfig } from 'vitest/config';

// Tests run in plain Node. Network access is mocked with vi.stubGlobal('fetch', ...);
// tests must never call real third-party sites.
export default defineConfig({
  resolve: {
    // The Workers TCP socket API exists only in the Workers runtime.
    alias: { 'cloudflare:sockets': new URL('./test/sockets.js', import.meta.url).pathname },
  },
  test: {
    environment: 'node',
    include: ['packages/**/*.test.js', 'apps/**/*.test.js', 'test/**/*.test.js', 'scripts/**/*.test.js'],
    restoreMocks: true,
    unstubGlobals: true,
    coverage: {
      provider: 'v8',
      include: ['packages/**/*.js', 'apps/**/*.js', 'scripts/**/*.mjs'],
      exclude: ['**/*.test.js', 'apps/panel/public/**', 'scripts/build-check.mjs'],
      reporter: ['text-summary', 'json-summary', 'html'],
      // The CI fails when coverage falls below these floors. Raise them as tests are added.
      thresholds: { statements: 95, branches: 90, functions: 93, lines: 97 },
    },
  },
});
