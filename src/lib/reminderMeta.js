// Shared reminder helpers — one place that decides what a reminder IS and
// whether it has a real time. Used by the Today calendar (grid + task
// strip + month view), the phone Reminders tab, and the laptop pop-up.

const MARKER_RE = /^\[(R[+-]?\d+|BDAY|ACA-PAY)\]\s*/

export function reminderMarker(r) {
  const m = String(r?.note || '').match(MARKER_RE)
  return m ? m[1] : null
}

// Note text with the internal [R+30] / [BDAY] / [ACA-PAY] prefix stripped.
export function cleanReminderNote(note) {
  return String(note || '').replace(MARKER_RE, '').trim()
}

// What kind of reminder this is, in plain words.
//   [R0]      → Policy effective
//   [R+30]    → 30-day check-in   ([R+N] → N-day check-in)
//   [BDAY]    → Birthday
//   [ACA-PAY] → ACA payment
//   otherwise → Call / Appt / Task
export function reminderType(r) {
  const m = reminderMarker(r)
  if (m === 'R0') return 'Policy effective'
  if (m === 'BDAY') return 'Birthday'
  if (m === 'ACA-PAY') return 'ACA payment'
  if (m && /^R[+-]?\d+$/.test(m)) {
    const n = parseInt(m.slice(1), 10)
    return `${Math.abs(n)}-day check-in`
  }
  return { call: 'Call', appt: 'Appt', task: 'Task' }[r?.kind] || 'Reminder'
}

// Does this reminder have a REAL time (hour grid), or is it day-only (task
// strip)? Explicit all_day wins. For older rows without the flag: auto
// retention reminders and anything at the old 10:00:00 "day" anchor are
// day-only.
export function isUntimed(r) {
  if (r?.all_day === true) return true
  if (r?.all_day === false) return false
  if (reminderMarker(r)) return true
  if (!r?.due_at) return true
  const d = new Date(r.due_at)
  return d.getHours() === 10 && d.getMinutes() === 0 && d.getSeconds() === 0
}

// "30-day check-in · Mackenzie Mcgouirk" / "Call · Sarah Lee" / "Task: pick up forms"
export function reminderTitle(r, lead) {
  const type = reminderType(r)
  const name = lead ? ([lead.first_name, lead.last_name].filter(Boolean).join(' ').trim() || lead.phone || '') : ''
  if (name) return `${type} · ${name}`
  const note = cleanReminderNote(r?.note)
  return note ? `${type}: ${note}` : type
}

// Day-only reminders are stored at 10:00 local on their day (keeps the
// existing Google Calendar sync + "due" logic working).
export function dayAnchor(date) {
  const d = new Date(date)
  d.setHours(10, 0, 0, 0)
  return d
}
