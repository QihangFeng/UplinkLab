import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: 'e2e',
  use: { baseURL: 'http://127.0.0.1:4181', channel: process.env.CI ? undefined : 'chrome' },
  webServer: [
    { command: 'npm run preview -- --host 127.0.0.1 --port 4181 --strictPort', port: 4181 },
    { command: 'npm run lab -- --port 4182 --strictPort', port: 4182 },
  ],
})
