import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App.jsx'
import './index.css'

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode><App /></React.StrictMode>
)

// Register the service worker (production only — dev iteration is way
// faster without a SW caching every module). The SW handles offline
// fallback for cached chunks and lets the agent keep working if their
// connection drops mid-call.
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch((e) => {
      // Don't blow up the app on SW registration failure — it's a
      // progressive enhancement, not load-bearing.
      console.warn('[sw] registration failed', e)
    })
  })
}
