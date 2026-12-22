import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
export default defineConfig({
  base: './',
  plugins: [react()],
  build: {
    sourcemap: false,
    rollupOptions: { input: { packages: 'index.html', hub: 'hub.html', settings: 'settings.html', storage: 'storage.html' } },
  },
});
