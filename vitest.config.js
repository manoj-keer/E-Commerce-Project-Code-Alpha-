import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['backend/tests/**/*.test.js'],
    globals: false,
    clearMocks: true,
    restoreMocks: true
  }
});
