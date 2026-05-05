import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
  server: {
    proxy: {
      '/webhooks': 'http://localhost:3001',
      '/events':   'http://localhost:3001',
      '/status':   'http://localhost:3001',
    },
  },
})
