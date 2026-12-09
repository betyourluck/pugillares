// spec 01 P0: 画面の種類 (P0_VARIANT) ごとに 1 つの入口だけを束ねる。
// 種類は '@variant' の alias で差し替えるので、ほかの種類のコードは実行ファイルに入らない。
import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';

const VARIANTS = ['blank', 'vue', 'react', 'monaco', 'monaco-min', 'cm6'];
const variant = process.env.P0_VARIANT ?? '';
if (!VARIANTS.includes(variant)) {
  throw new Error(`P0_VARIANT は ${VARIANTS.join(' / ')} のどれか (今は "${variant}")`);
}

export default defineConfig({
  plugins: [vue(), react()],
  resolve: {
    alias: {
      '@variant': fileURLToPath(new URL(`./src/variants/${variant}`, import.meta.url)),
    },
  },
  define: {
    __P0_VARIANT__: JSON.stringify(variant),
  },
  clearScreen: false,
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    target: 'es2022',
  },
});
