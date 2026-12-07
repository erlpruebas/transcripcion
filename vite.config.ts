import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig(({ command }) => ({
  base: './',
  envDir: command === 'build' ? false : undefined,
  plugins: [react()],
}));
