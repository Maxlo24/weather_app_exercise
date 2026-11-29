import { defineConfig } from 'vitest/config';
export default defineConfig({ test: { include: ['tests/**/*.test.{ts,tsx}'], testTimeout: 15000, restoreMocks: true, env: { DEBUG_PRINT_LIMIT: '1500' } } });
