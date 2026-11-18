import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    // better-sqlite3 + a per-file temp DATA_DIR: keep files isolated
    pool: 'forks',
  },
});
