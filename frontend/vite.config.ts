import { defineConfig } from 'vite'
import { wslTransport } from './wsl.ts'
import react from '@vitejs/plugin-react'

export default defineConfig(({ mode }) => ({
  base: './',
  plugins: [
    react(),
    mode === 'lab' && process.env.UPLINK_WSL
      ? wslTransport(process.env.UPLINK_WSL, Number(process.env.UPLINK_PORT ?? 8080))
      : null,
  ],
  server: {
    host: '127.0.0.1',
    proxy:
      mode === 'lab' && !process.env.UPLINK_WSL
        ? {
            '/api/experiments': {
              target: process.env.UPLINK_API ?? 'http://127.0.0.1:8080',
              rewrite: (path) => path.slice(4),
            },
          }
        : undefined,
  },
}))
