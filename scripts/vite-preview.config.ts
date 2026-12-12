import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Development fixtures run only on the local Vite server, not in an RTW.
export default defineConfig({
  plugins: [react()],
  server: { host: '127.0.0.1' },
});
