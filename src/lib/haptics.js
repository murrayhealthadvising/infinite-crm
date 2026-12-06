// Tiny haptic feedback helper for mobile. iOS Safari supports the
// Vibration API as of iOS 16.4+; older iPhones no-op silently, which is
// exactly what we want (no error, no fallback needed).
//
// Three intensities keyed to the event's weight:
//   tap     — a 10ms buzz. Confirms a button registered. Use on the
//             Call button, stage moves, note saves.
//   confirm — a short double-tap (30ms + 50ms gap + 30ms). Use on
//             important toggles: opt-out, soft-delete, app finalize.
//   warn    — a longer 60ms buzz. Use on destructive confirms.
//
// Call these inside your existing click handlers — no refactor of the UI
// needed. Fails-closed: if vibrate isn't available or the device is in
// silent mode, nothing happens and no error throws.

function safe(pattern) {
  if (typeof navigator === 'undefined') return
  if (typeof navigator.vibrate !== 'function') return
  try { navigator.vibrate(pattern) } catch { /* ignore */ }
}

export const haptic = {
  tap:     () => safe(10),
  confirm: () => safe([30, 50, 30]),
  warn:    () => safe(60),
}
