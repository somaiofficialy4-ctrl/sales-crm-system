import { defineConfig, configDefaults } from 'vitest/config';
import react from '@vitejs/plugin-react';
import tailwind from '@tailwindcss/vite';

export default defineConfig({
  plugins: [react(), tailwind()],
  test: {
    dir: 'tests',
    exclude: [
      ...configDefaults.exclude,
      '**/.packaging-cache/**'
    ]
  },
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:3000',
        changeOrigin: false
      }
    }
  },
  build: {
    outDir: 'dist/client'
  },

  optimizeDeps: {
    include: ['recharts']
  }
});
