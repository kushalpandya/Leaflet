// SPDX-License-Identifier: AGPL-3.0-only
import { defineConfig, mergeConfig } from 'vitest/config';
import viteConfig from './vite.config.ts';

export default mergeConfig(
  viteConfig,
  defineConfig({
    test: {
      include: ['tests/unit/**/*.test.ts'],
      environment: 'node',
      globalSetup: ['tests/fixtures/make.ts'],
    },
  }),
);
