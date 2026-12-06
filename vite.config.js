import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// Infinite CRM — production build config
//
// Two scale-oriented changes:
//
// 1. manualChunks — splits heavy vendor libraries into their own chunks so
//    the main app bundle stays small. React + Supabase + jsPDF + date-fns
//    each cache separately in the browser; a code change in our app
//    doesn't invalidate the vendor chunks, so repeat loads are fast.
//
// 2. esbuild drop — strips `console.log` / `console.debug` from production
//    builds only. Our 180+ debug logs are great in dev and in the
//    Cloudflare Worker (where they're actually read) but they just bloat
//    the browser bundle and pollute agents' DevTools. `console.error` and
//    `console.warn` stay — we WANT those in prod for support debugging.
export default defineConfig(({ mode }) => ({
  plugins: [react()],
  build: {
    sourcemap: true,
    rollupOptions: {
      output: {
        manualChunks: {
          'vendor-react':    ['react', 'react-dom', 'react-router-dom'],
          'vendor-supabase': ['@supabase/supabase-js'],
          'vendor-pdf':      ['jspdf'],
          'vendor-dates':    ['date-fns'],
          'vendor-icons':    ['lucide-react'],
        },
      },
    },
  },
  // esbuild runs during `vite build` production builds. Mark the noisy
  // console methods as pure so dead-code elimination removes them, but
  // KEEP console.error and console.warn — we want those surfacing in agent
  // DevTools so we have something to grep when a bug is reported. `debugger`
  // statements always go.
  esbuild: mode === 'production'
    ? { pure: ['console.log', 'console.debug', 'console.info'], drop: ['debugger'] }
    : undefined,
}))
