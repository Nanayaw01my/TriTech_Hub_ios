import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import legacy from '@vitejs/plugin-legacy'

export default defineConfig({
  plugins: [
    react(),
    // Older phones (Android 7/8 and copy phones) have an old built-in browser
    // (WebView) that can't run the modern build and showed a blank white page.
    // This adds a second, older-style build that only those phones load
    // (through <script nomodule>); new phones keep the modern one.
    legacy({
      targets: ['chrome >= 52', 'android >= 5', 'safari >= 11', 'firefox >= 60'],
      modernPolyfills: true,
    }),
  ],
  build: {
    outDir: '../backend/public',
    emptyOutDir: true,
  },
  server: {
    proxy: {
      '/api': 'http://localhost:5000',
      '/uploads': 'http://localhost:5000'
    }
  }
})
