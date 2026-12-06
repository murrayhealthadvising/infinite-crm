// Recently-worked leads tracker. Keeps a per-agent, local-storage-backed
// list of the last N lead IDs the agent opened. Powers the "Recently
// worked" strip at the top of the Leads page so agents can jump back to
// a hot lead without searching.
//
// Scoped per user_id — switching accounts on the same browser keeps lists
// separate. Falls back to an empty list on read errors (localStorage
// blocked, quota exceeded, etc.).

const CAP = 10  // keep the newest 10 — plenty for a sidebar strip

function key(uid) { return `recent-leads:${uid || 'anon'}` }

export function getRecentLeadIds(uid) {
  try {
    const raw = localStorage.getItem(key(uid))
    if (!raw) return []
    const arr = JSON.parse(raw)
    return Array.isArray(arr) ? arr.filter(x => typeof x === 'string') : []
  } catch { return [] }
}

// Push a lead to the front of the list. Removes any earlier occurrence so
// the newest-at-front invariant holds. Idempotent on repeated calls.
export function pushRecentLead(uid, leadId) {
  if (!leadId) return
  try {
    const current = getRecentLeadIds(uid)
    const dedupe = current.filter(id => id !== leadId)
    const next = [leadId, ...dedupe].slice(0, CAP)
    localStorage.setItem(key(uid), JSON.stringify(next))
  } catch { /* localStorage quota / private mode — just skip */ }
}

// Drop a specific lead (used when a lead is deleted or the agent
// explicitly wants to clear it from the strip).
export function dropRecentLead(uid, leadId) {
  try {
    const current = getRecentLeadIds(uid)
    const next = current.filter(id => id !== leadId)
    localStorage.setItem(key(uid), JSON.stringify(next))
  } catch { /* ignore */ }
}
