import { defineConfig } from 'vitest/config';

// Unit tests only (src/**/*.test.ts); the Playwright specs in e2e/ run separately
export default defineConfig({
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
  },
});
