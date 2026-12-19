import { defineConfig } from 'vitest/config';

// Tests run in plain Node. Network access is mocked with vi.stubGlobal('fetch', ...);
// tests must never call real third-party sites.
export default defineConfig({
  test: {
    environment: 'node',
    include: ['packages/**/*.test.js', 'apps/**/*.test.js', 'test/**/*.test.js', 'scripts/**/*.test.js'],
    restoreMocks: true,
    unstubGlobals: true,
  },
});
