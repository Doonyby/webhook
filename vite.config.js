import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
  server: {
    proxy: {
      '/webhooks': { target: 'http://localhost:3001', changeOrigin: true },
      '/events':   { target: 'http://localhost:3001', changeOrigin: true },
      '/status':   { target: 'http://localhost:3001', changeOrigin: true },
    },
  },
})
