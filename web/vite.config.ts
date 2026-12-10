import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// BASE_PATH=<префикс> — сборка веб-версии для своего домена (nginx срезает префикс).
// Задаётся без слэшей: Git Bash на Windows превращает «/story/» в путь к файлу.
const prefix = (process.env.BASE_PATH ?? '').replace(/^.*?([\w-]+)\/?$/, '$1').replace(/^\/+|\/+$/g, '');
export default defineConfig({
  base: prefix ? `/${prefix}/` : '/',
  plugins: [react()],
  build: { outDir: '../dist/public', emptyOutDir: true, chunkSizeWarningLimit: 1500 },
  server: { port: 5173, proxy: { '/api': 'http://127.0.0.1:8090' } },
});
