import { supabase } from './supabase'

// Fire-and-forget error reporter. Writes to the crm_errors table so Nic
// can see production crashes from the Admin panel without agents having
// to screenshot DevTools.
//
// Safe from re-entrance: if reporting itself fails we just log to console
// and move on — no infinite error-reporting loops.

let reporting = false  // in-flight guard

export async function reportError({ message, stack, componentStack, context } = {}) {
  if (!message || reporting) return
  reporting = true
  try {
    let userId = null, email = null
    try {
      const { data } = await supabase.auth.getUser()
      userId = data?.user?.id || null
      email  = data?.user?.email || null
    } catch { /* ignore */ }

    const row = {
      user_id:         userId,
      email,
      url:             typeof window !== 'undefined' ? window.location.href : null,
      user_agent:      typeof navigator !== 'undefined' ? (navigator.userAgent || null) : null,
      message:         String(message).slice(0, 2000),
      stack:           stack ? String(stack).slice(0, 8000) : null,
      component_stack: componentStack ? String(componentStack).slice(0, 8000) : null,
      context:         context && typeof context === 'object' ? context : null,
    }
    await supabase.from('crm_errors').insert(row)
  } catch (e) {
    try { console.warn('[errorReport] failed to log error', e) } catch {}
  } finally {
    reporting = false
  }
}

// Global installer — wire window.onerror and unhandledrejection so we
// catch everything, not just React-component crashes. ErrorBoundary
// calls reportError separately with the component stack.
export function installGlobalErrorReporting() {
  if (typeof window === 'undefined') return
  if (window.__infiniteErrorsInstalled) return
  window.__infiniteErrorsInstalled = true
  window.addEventListener('error', (ev) => {
    reportError({
      message: ev.message || 'window.error',
      stack: ev.error?.stack || null,
      context: { type: 'window.error', filename: ev.filename, lineno: ev.lineno, colno: ev.colno },
    })
  })
  window.addEventListener('unhandledrejection', (ev) => {
    const reason = ev.reason
    reportError({
      message: (reason && (reason.message || String(reason))) || 'unhandledrejection',
      stack: reason?.stack || null,
      context: { type: 'unhandledrejection' },
    })
  })
}
