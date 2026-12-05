import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// GitHub Pages project site обслуживает репо под /uuwv-stands/.
export default defineConfig({
  plugins: [react()],
  base: '/uuwv-stands/',
  build: { outDir: 'dist' },
});
