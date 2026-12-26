// SPDX-License-Identifier: AGPL-3.0-only
import { defineConfig } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';

export default defineConfig({
  plugins: [svelte()],
  build: {
    target: 'es2022',
  },
  worker: {
    format: 'es',
  },
});
