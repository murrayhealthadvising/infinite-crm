import { createContext, useContext, useState, useEffect } from 'react'
import { supabase, DEFAULT_TAGS } from '../lib/supabase'
import { isGcalConnected, createCalendarEvent } from '../lib/gcal'

const AppContext = createContext(null)

// ---- Stage <-> Status compatibility ---------------------------------------
// The DB uses `status` (capitalized labels like "Not Started", "Interested"),
// but a lot of legacy components still pass `stage` ids ("not-started", etc.)
// These helpers let new + old code coexist.
const STATUS_LABELS = ['Not Started','Interested','Apt','Ghosted','Sold','Aged','Stop','Long Term']
const stageIdToStatus = {
  'not-started': 'Not Started', 'interested': 'Interested', 'apt': 'Apt',
  'ghosted': 'Ghosted', 'sold': 'Sold', 'aged': 'Aged', 'stop': 'Stop', 'long-term': 'Long Term',
}
const statusToStageId = Object.fromEntries(Object.entries(stageIdToStatus).map(([id, s]) => [s, id]))
function leadStatusOf(lead) {
  if (!lead) return 'Not Started'
  if (lead.status) return lead.status
  if (lead.stage) return stageIdToStatus[lead.stage] || 'Not Started'
  return 'Not Started'
}

export function AppProvider({ children }) {
  const [leads, setLeads] = useState([])
  const [activities, setActivities] = useState({})
  const [tags, setTags] = useState(DEFAULT_TAGS)
  const [loading, setLoading] = useState(true)
  // When a refresh errors (Supabase throttle, network blip, RLS error) we
  // store the message here so the UI can show a banner + Retry rather than
  // just silently rendering an empty leads list.
  const [loadError, setLoadError] = useState(null)
  const [authLoading, setAuthLoading] = useState(true)
  const [session, setSession] = useState(null)
  const [profile, setProfile] = useState(null)
  const [sidebarOpen, setSidebarOpen] = useState(true)
  // When a lead is moved to "Sold", we fire a modal asking for product details.
  // The modal lives at the App level so any caller (Leads card, Pipeline drag,
  // LeadDetail dropdown, kanban) automatically triggers it.
  const [pendingSoldLeadId, setPendingSoldLeadId] = useState(null)

  // Auth listener
  useEffect(() => {
    supabase.auth.getSession().then(({ data: { session } }) => { setSession(session); setAuthLoading(false) })
    const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, session) => { setSession(session); setAuthLoading(false) })
    return () => { try { subscription?.unsubscribe?.() } catch {} }
  }, [])

  // Load profile when session changes (auto-promotes Murray to admin)
  useEffect(() => {
    if (session?.user) loadProfile(session.user); else setProfile(null)
  }, [session?.user?.id])

  const loadProfile = async (sUser) => {
    try {
      let { data, error } = await supabase.from('profiles').select('*').eq('user_id', sUser.id).maybeSingle()
      if (error && error.code !== 'PGRST116') { console.error('loadProfile error:', error) }
      const isMurray = sUser.email === 'murrayhealthadvising@gmail.com'
      if (!data) {
        // Brand-new sign-up. Everyone starts as 'pending' EXCEPT Murray
        // (bootstrap admin) so they can't wander into the app without being
        // approved. Admin panel has an Approve button that flips them to 'agent'.
        const fallback = {
          user_id: sUser.id,
          email: sUser.email || '',
          full_name: sUser.user_metadata?.full_name || (sUser.email ? sUser.email.split('@')[0] : 'Agent'),
          role: isMurray ? 'admin' : 'pending',
        }
        try {
          const { data: newProfile } = await supabase.from('profiles').upsert(fallback, { onConflict: 'user_id' }).select().maybeSingle()
          setProfile(newProfile || fallback)
        } catch (e) { setProfile(fallback) }
      } else {
        if (isMurray && data.role !== 'admin') {
          try { await supabase.from('profiles').update({ role: 'admin' }).eq('user_id', sUser.id) } catch {}
          data = { ...data, role: 'admin' }
        }
        if (!data.full_name) data.full_name = (sUser.email ? sUser.email.split('@')[0] : 'Agent')
        setProfile(data)
      }
    } catch (e) {
      console.error('loadProfile exception:', e)
      setProfile({
        user_id: sUser.id,
        email: sUser.email || '',
        full_name: sUser.email ? sUser.email.split('@')[0] : 'Agent',
        role: sUser.email === 'murrayhealthadvising@gmail.com' ? 'admin' : 'agent',
      })
    }
  }

  // Load leads + realtime subscription so worker-inserted leads appear live.
  // Re-run when profile changes too, since runners filter by their lead_agent_id.
  //
  // Chrome throttles tabs that use >~1% CPU in the background. The realtime
  // channel + its heartbeat keeps a websocket warm and processes incoming
  // UPDATE payloads continuously, which was tripping that threshold on
  // Nic's MacBook. Solution: tear the channel DOWN when the tab goes
  // hidden and set it back up on visibilitychange → visible. The initial
  // refreshLeads() on re-focus catches up on anything we missed while hidden.
  useEffect(() => {
    if (!session?.user) { setLeads([]); setLoading(false); return }
    refreshLeads()
    const targetId = (profile?.role === 'runner' && profile?.lead_agent_id)
      ? profile.lead_agent_id
      : session.user.id
    let channel = null
    // Debounce UPDATE events — when an agent types in a note, every
    // keystroke writes to Supabase, which fires UPDATE back to EVERY
    // subscribed client. Without a debounce 60 keystrokes = 60 re-renders
    // of all visible lead cards. Buffer updates and flush every 200ms;
    // the user doesn't see any visible delay.
    const pendingUpdates = new Map()  // id → row
    let updateTimer = null
    const flushUpdates = () => {
      if (pendingUpdates.size === 0) return
      const batch = Array.from(pendingUpdates.values())
      pendingUpdates.clear()
      setLeads(prev => {
        const byId = new Map(prev.map(l => [l.id, l]))
        for (const row of batch) {
          const existing = byId.get(row.id)
          if (existing) byId.set(row.id, { ...existing, ...row })
        }
        return Array.from(byId.values())
      })
    }
    const scheduleFlush = () => {
      if (updateTimer) return
      updateTimer = setTimeout(() => { updateTimer = null; flushUpdates() }, 200)
    }

    const subscribe = () => {
      if (channel) return
      try {
        // Supabase postgres_changes supports a server-side filter — adding
        // `filter: 'user_id=eq.<targetId>'` means Supabase only sends events
        // for rows this user owns. Previously every change on every lead was
        // broadcast to every client and we filtered in JS. At 5 users this
        // is fine; at 50 it saves measurable egress. Zero behavior change,
        // just efficiency.
        const filter = `user_id=eq.${targetId}`
        channel = supabase
          .channel('leads-changes-' + targetId)
          .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'leads', filter }, (payload) => {
            const row = payload.new; if (!row) return
            setLeads(prev => prev.find(l => l.id === row.id) ? prev : [row, ...prev])
          })
          .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'leads', filter }, (payload) => {
            const row = payload.new; if (!row) return
            pendingUpdates.set(row.id, row)
            scheduleFlush()
          })
          .on('postgres_changes', { event: 'DELETE', schema: 'public', table: 'leads', filter }, (payload) => {
            const oldRow = payload.old; if (!oldRow) return
            setLeads(prev => prev.filter(l => l.id !== oldRow.id))
          })
          .subscribe()
      } catch (e) { console.error('realtime subscribe failed:', e) }
    }
    const unsubscribe = () => {
      try { if (channel) supabase.removeChannel(channel) } catch {}
      channel = null
      // Cancel any pending debounced flush — tab is going away or we're
      // resubscribing, no point applying stale updates.
      if (updateTimer) { clearTimeout(updateTimer); updateTimer = null }
      pendingUpdates.clear()
    }
    subscribe()
    const onVisibility = () => {
      if (document.hidden) {
        unsubscribe()
      } else {
        subscribe()
        refreshLeads()  // catch up on anything that landed while hidden
      }
    }
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      document.removeEventListener('visibilitychange', onVisibility)
      unsubscribe()
    }
  }, [session?.user?.id, profile?.role, profile?.lead_agent_id])

  const refreshLeads = async () => {
    if (!session?.user) { setLoading(false); return }
    // Runners pull their lead-agent's leads; everyone else pulls their own.
    const targetId = (profile?.role === 'runner' && profile?.lead_agent_id)
      ? profile.lead_agent_id
      : session.user.id
    setLoading(true)
    setLoadError(null)
    try {
      // Paginated leads fetch — Supabase REST hard-caps a single query at
      // 1000 rows (that's why Nic's count was stuck at 1000). Loop with
      // .range() in 1000-row pages until we've pulled everything. Also runs
      // in parallel with the pitch queue + recent activities fetches so the
      // initial-load wait isn't the sum of all three.
      const PAGE_SIZE = 1000
      const fetchAllLeads = async () => {
        const all = []
        for (let page = 0; page < 50; page++) {
          const from = page * PAGE_SIZE
          const to = from + PAGE_SIZE - 1
          const { data, error } = await supabase
            .from('leads').select('*')
            .eq('user_id', targetId)
            .is('deleted_at', null)  // ← soft-delete: hide trashed rows
            .order('created_at', { ascending: false })
            .range(from, to)
          if (error) throw error
          if (!Array.isArray(data) || data.length === 0) break
          all.push(...data)
          if (data.length < PAGE_SIZE) break  // last page
        }
        return all
      }
      const [leadsRes] = await Promise.allSettled([
        fetchAllLeads(),
        (async () => { try { await refreshPitchQueue() } catch (e) { console.error('refreshLeads → pitchQueue exception:', e) } })(),
        (async () => { try { await refreshLastActivities() } catch (e) { console.error('refreshLeads → lastActivities exception:', e) } })(),
      ])
      if (leadsRes.status === 'fulfilled') {
        if (Array.isArray(leadsRes.value)) setLeads(leadsRes.value)
      } else {
        console.error('refreshLeads leads promise rejected:', leadsRes.reason)
        setLoadError(String(leadsRes.reason?.message || leadsRes.reason))
      }
    } catch (e) {
      console.error('refreshLeads exception:', e)
      setLoadError(String(e?.message || e))
    }
    setLoading(false)
  }

  // Recent-activities map for the Leads list cards. Keeps the LAST 5
  // activities per lead so cards can show a scrollable mini-log instead of
  // requiring the agent to click into LeadDetail. One bulk query for the
  // user's 1500 most-recent activities — grouped client-side.
  const [lastActivityByLead, setLastActivityByLead] = useState({})        // singleton — last 1 (kept for back-compat)
  const [recentActivitiesByLead, setRecentActivitiesByLead] = useState({}) // arrays — last 5 each
  const refreshLastActivities = async () => {
    if (!session?.user?.id) { setLastActivityByLead({}); setRecentActivitiesByLead({}); return }
    const targetId = (profile?.role === 'runner' && profile?.lead_agent_id)
      ? profile.lead_agent_id
      : session.user.id
    try {
      const { data, error } = await supabase
        .from('activities')
        .select('id, lead_id, type, note, created_at')
        .eq('user_id', targetId)
        .order('created_at', { ascending: false })
        .limit(1500)
      if (error) { console.error('[lastActivities] fetch failed:', error); return }
      const head = {}
      const recents = {}
      for (const row of (data || [])) {
        if (!row.lead_id) continue
        if (!recents[row.lead_id]) recents[row.lead_id] = []
        if (recents[row.lead_id].length < 5) recents[row.lead_id].push({
          id: row.id, type: row.type, note: row.note, created_at: row.created_at,
        })
        if (!head[row.lead_id]) head[row.lead_id] = { type: row.type, note: row.note, created_at: row.created_at }
      }
      setLastActivityByLead(head)
      setRecentActivitiesByLead(recents)
    } catch (e) { console.error('[lastActivities] threw:', e) }
  }

  // Tags (pipeline stages) — every agent owns a personal copy of the 8 defaults
  // PLUS any custom stages they add. They can edit/recolor/reorder/delete any
  // of them independently of teammates. Runners see their lead-agent's stages
  // via RLS, read-only.
  useEffect(() => {
    if (!session) return
    const loadTags = async () => {
      try {
        const { data } = await supabase.from('tags').select('*').order('sort_order')
        if (data && data.length > 0) { setTags(data); return }
        // Fresh agent (no rows yet) → seed their own copies of the 8 defaults
        if (profile?.role === 'runner') { setTags([]); return }
        const seed = DEFAULT_TAGS.map((t, i) => ({ ...t, user_id: session.user.id, sort_order: i }))
        const { data: inserted, error } = await supabase.from('tags').insert(seed).select()
        if (!error && inserted) setTags(inserted)
        else setTags(DEFAULT_TAGS)
      } catch (e) { /* keep DEFAULT_TAGS */ }
    }
    loadTags()
  }, [session?.user?.id, profile?.role])

  // ---- API exposed to consumers --------------------------------------------
  const signOut = async () => {
    try { await supabase.auth.signOut() } catch {}
    setLeads([]); setProfile(null); setSession(null)
  }

  const getTag = (stageOrStatus) => {
    if (!Array.isArray(tags) || tags.length === 0) return DEFAULT_TAGS[0]
    if (!stageOrStatus) return tags[0]
    // Try to match by id (legacy "stage" id), label (status), or both
    const id = String(stageOrStatus).toLowerCase()
    const exactId = tags.find(t => t.id === stageOrStatus || t.id === id)
    if (exactId) return exactId
    const exactLabel = tags.find(t => (t.label || '').toLowerCase() === id)
    if (exactLabel) return exactLabel
    // Map status string → stage id and try
    const mapped = statusToStageId[stageOrStatus]
    if (mapped) {
      const m = tags.find(t => t.id === mapped)
      if (m) return m
    }
    return tags[0]
  }

  const addTag = async (tag) => {
    const uid = session?.user?.id
    const newTag = {
      ...tag,
      id: tag.label.toLowerCase().replace(/\s+/g, '-') + '-' + Date.now(),
      sort_order: tags.length,
      user_id: uid,
    }
    try {
      const { data } = await supabase.from('tags').insert([newTag]).select().single()
      if (data) setTags(prev => [...prev, data])
    } catch (e) { setTags(prev => [...prev, newTag]) }
  }
  // Tags table now uses composite key (id, user_id) — scope updates/deletes
  // to the current user so RLS doesn't reject and we can't accidentally touch
  // someone else's row of the same id.
  const updateTag = async (id, updates) => {
    const uid = session?.user?.id
    try { await supabase.from('tags').update(updates).eq('id', id).eq('user_id', uid) } catch {}
    setTags(prev => prev.map(t => t.id === id ? { ...t, ...updates } : t))
  }
  const deleteTag = async (id) => {
    const uid = session?.user?.id
    try { await supabase.from('tags').delete().eq('id', id).eq('user_id', uid) } catch {}
    setTags(prev => prev.filter(t => t.id !== id))
  }

  // Persist a new ordering of stage IDs by writing sort_order back to the DB.
  // Optimistic: update local state immediately, then fan out per-row updates.
  const reorderTags = async (orderedIds) => {
    const uid = session?.user?.id
    setTags(prev => {
      const map = new Map(prev.map(t => [t.id, t]))
      return orderedIds.map((id, i) => ({ ...(map.get(id) || { id }), sort_order: i }))
    })
    try {
      await Promise.all(orderedIds.map((id, i) =>
        supabase.from('tags').update({ sort_order: i }).eq('id', id).eq('user_id', uid)
      ))
    } catch (e) { console.error('reorderTags failed:', e) }
  }

  // Optimistic update. Local state flips INSTANTLY so the UI never feels
  // laggy; the Supabase write happens in the background. If the DB rejects
  // the write (RLS, network blip, quota), we roll back to the previous
  // value — rare but handled. Previously we awaited the write first, which
  // added 150-400ms of latency to every stage change / note save on a
  // slow connection.
  const updateLead = async (id, updates) => {
    const now = new Date().toISOString()
    let prevRow = null
    setLeads(prev => prev.map(l => {
      if (l.id === id) { prevRow = l; return { ...l, ...updates, last_activity: now } }
      return l
    }))
    try {
      const { error } = await supabase.from('leads').update({ ...updates, last_activity: now }).eq('id', id)
      if (error) throw error
    } catch (e) {
      console.error('updateLead error — rolling back:', e)
      if (prevRow) setLeads(prev => prev.map(l => l.id === id ? prevRow : l))
    }
  }

  // Soft delete — sets leads.deleted_at = now() instead of destroying the
  // row. The lead vanishes from the list (refreshLeads filters deleted_at
  // IS NULL) but is still in Supabase for 30 days, letting admins restore
  // via the Trash view. `restoreLead` flips it back. Runners can't delete.
  const deleteLead = async (id) => {
    if (!id) return false
    if (profile?.role === 'runner') { console.warn('runners cannot delete leads'); return false }
    try {
      const now = new Date().toISOString()
      const { error } = await supabase.from('leads').update({ deleted_at: now }).eq('id', id)
      if (error) { console.error('deleteLead error:', error); return false }
      setLeads(prev => prev.filter(l => l.id !== id))
      return true
    } catch (e) { console.error('deleteLead exception:', e); return false }
  }

  const deleteLeads = async (ids) => {
    if (!Array.isArray(ids) || ids.length === 0) return 0
    if (profile?.role === 'runner') { console.warn('runners cannot delete leads'); return 0 }
    const now = new Date().toISOString()
    let deleted = 0
    const CHUNK = 100
    for (let i = 0; i < ids.length; i += CHUNK) {
      const chunk = ids.slice(i, i + CHUNK)
      try {
        const { error } = await supabase.from('leads').update({ deleted_at: now }).in('id', chunk)
        if (error) { console.error('deleteLeads chunk error:', error) }
        else deleted += chunk.length
      } catch (e) { console.error('deleteLeads exception:', e) }
    }
    if (deleted > 0) setLeads(prev => prev.filter(l => !ids.includes(l.id)))
    return deleted
  }

  // Restore a soft-deleted lead (admin only). Nulls deleted_at and the row
  // reappears on the next refresh.
  const restoreLead = async (id) => {
    if (!id) return false
    if (profile?.role === 'runner') return false
    try {
      const { error } = await supabase.from('leads').update({ deleted_at: null }).eq('id', id)
      if (error) { console.error('restoreLead error:', error); return false }
      await refreshLeads()
      return true
    } catch (e) { console.error('restoreLead exception:', e); return false }
  }

  // List trashed leads (admin view). Returns the rows directly instead of
  // merging into main state so the Trash section can show them separately.
  const listTrashedLeads = async () => {
    if (!session?.user) return []
    const targetId = (profile?.role === 'runner' && profile?.lead_agent_id)
      ? profile.lead_agent_id : session.user.id
    try {
      const { data, error } = await supabase
        .from('leads').select('*')
        .eq('user_id', targetId)
        .not('deleted_at', 'is', null)
        .order('deleted_at', { ascending: false })
        .limit(500)
      if (error) { console.error('listTrashedLeads error:', error); return [] }
      return Array.isArray(data) ? data : []
    } catch (e) { console.error('listTrashedLeads exception:', e); return [] }
  }

  // Wipe ALL leads for the current user — used by "Delete all" button
  const deleteAllLeadsForUser = async () => {
    if (!session?.user?.id) return 0
    const before = leads.length
    try {
      const { error } = await supabase.from('leads').delete().eq('user_id', session.user.id)
      if (error) { console.error('deleteAllLeadsForUser error:', error); return 0 }
      setLeads([])
      return before
    } catch (e) { console.error('deleteAllLeadsForUser exception:', e); return 0 }
  }

  const updateLeadStage = async (leadId, newStage) => {
    // newStage may be a stage id ("interested", "quoted-1730000000") OR a
    // status label ("Interested"). Resolve in priority order:
    //   1. Exact match on a tag's id (covers custom stages too)
    //   2. Status label → stage id (legacy)
    //   3. Stage id → status label (legacy)
    //   4. Pass through as-is (assume it's a valid id)
    let stageId = newStage
    let stageLabel = ''
    const safeTags = Array.isArray(tags) ? tags : []
    const matchById = safeTags.find(t => t.id === newStage)
    if (matchById) { stageId = matchById.id; stageLabel = matchById.label }
    else {
      const matchByLabel = safeTags.find(t => (t.label || '').toLowerCase() === String(newStage).toLowerCase())
      if (matchByLabel) { stageId = matchByLabel.id; stageLabel = matchByLabel.label }
      else if (stageIdToStatus[newStage]) { stageId = newStage; stageLabel = stageIdToStatus[newStage] }
      else if (STATUS_LABELS.includes(newStage)) { stageLabel = newStage; stageId = statusToStageId[newStage] || newStage }
      else { stageId = newStage; stageLabel = newStage }
    }
    // No-op guard: dragging a lead back into the SAME column it's already in
    // shouldn't reset the "Xd in stage" badge or spam the activity log.
    const current = leads.find(l => l.id === leadId)
    if (current && current.stage === stageId) return

    // Stamp stage_changed_at so the "Xd in stage" badge on Pipeline cards
    // tracks how long the lead has been sitting in this bucket.
    await updateLead(leadId, { stage: stageId, stage_changed_at: new Date().toISOString() })
    try { await addActivity(leadId, 'status', `Stage changed to: ${stageLabel || stageId}`) } catch {}
    if (stageId === 'sold') {
      const lead = leads.find(l => l.id === leadId)
      const hasDetails = lead && (lead.carrier || lead.plan_choice || lead.premium)
      if (!hasDetails) setPendingSoldLeadId(leadId)
    }
    // Auto-unenroll from PitchPrfct on terminal-ish stages so drip texts stop
    // firing after a lead is booked / sold / opted out. Fire-and-forget — a
    // failure here should never block the stage change. Also cancels any
    // pending queue row so a delayed enroll doesn't fire post-unenroll.
    const STOP_TEXTING_STAGES = new Set(['apt', 'sold', 'stop', 'dnq'])
    if (STOP_TEXTING_STAGES.has(stageId) && session?.user?.id) {
      const WORKER_URL = (import.meta.env.VITE_CRM_WORKER_URL
        || 'https://infinite-crm-webhook.murrayhealthadvising.workers.dev').replace(/\/+$/, '')
      fetch(`${WORKER_URL}/pp-unenroll`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ agent_id: session.user.id, lead_id: leadId }),
      })
        .then(r => r.json().catch(() => ({})))
        .then(j => {
          if (j?.ok) {
            console.info('[pp-unenroll] lead', leadId, 'stage=' + stageId, '→ unenrolled')
            addActivity(leadId, 'status', `Auto-unenrolled from PitchPrfct workflows (stage → ${stageLabel || stageId})`).catch(() => {})
          } else {
            console.warn('[pp-unenroll] failed for lead', leadId, j)
          }
        })
        .catch(e => console.warn('[pp-unenroll] threw for lead', leadId, e))
    }
  }

  // Whitelist of columns the leads table actually has. Prevents PGRST204
  // ("column not found in schema cache") when callers hand us extra fields.
  const LEADS_COLUMNS = new Set([
    'first_name','last_name','phone','email','city','state','zip','address','street_address',
    'source','notes','notes_b','comments','dob','gender','age','age_range','smoker','spouse_age','num_children',
    'income','household','external_id','agent','agent_id','campaign','price',
    'premium','carrier','current_carrier','effective_date','plan_choice','monthly_budget','best_contact_time',
    'tags','stage','is_sold','user_id','created_at','last_activity',
    'runner',  // free-text attribution: who actually worked the lead
    'stage_changed_at',  // when the lead's stage was last updated (drives "time in stage" badge)
    'custom_fields',  // user-defined {key: value} pairs the agent adds in Edit
  ])
  const sanitizeForInsert = (lead) => {
    const out = {}
    for (const [k, v] of Object.entries(lead)) {
      if (LEADS_COLUMNS.has(k) && v !== undefined && v !== '') out[k] = v
    }
    return out
  }
  // status -> stage id resolver (only stage exists in schema)
  const resolveStage = (lead) => {
    if (lead.stage) return lead.stage
    if (lead.status) return statusToStageId[lead.status] || 'not-started'
    return 'not-started'
  }

  const addLead = async (lead) => {
    try {
      const merged = { ...lead }
      delete merged.id
      merged.user_id = session?.user?.id
      merged.stage = resolveStage(merged)
      merged.created_at = merged.created_at || new Date().toISOString()
      merged.last_activity = merged.last_activity || new Date().toISOString()
      const newLead = sanitizeForInsert(merged)
      const { data, error } = await supabase.from('leads').insert([newLead]).select().single()
      if (error) { console.error('addLead error:', error); return newLead }
      if (data) { setLeads(prev => [data, ...prev]); return data }
    } catch (e) { console.error('addLead exception:', e) }
    return lead
  }

  const bulkAddLeads = async (leadsToAdd) => {
    if (!Array.isArray(leadsToAdd) || leadsToAdd.length === 0) return 0
    const now = new Date().toISOString()
    const cleaned = leadsToAdd.map(lead => {
      const merged = { ...lead }
      merged.user_id = session?.user?.id
      merged.stage = resolveStage(merged)
      merged.created_at = merged.created_at || now
      merged.last_activity = merged.last_activity || now
      return sanitizeForInsert(merged)
    })
    let inserted = 0
    const BATCH = 50
    for (let i = 0; i < cleaned.length; i += BATCH) {
      const batch = cleaned.slice(i, i + BATCH)
      try {
        const { data, error } = await supabase.from('leads').insert(batch).select('id')
        if (error) {
          console.error('bulkAddLeads batch error:', error)
          // fallback to one-by-one
          for (const l of batch) {
            try { const { error: e2 } = await supabase.from('leads').insert([l]); if (!e2) inserted++ } catch {}
          }
        } else inserted += (data?.length || batch.length)
      } catch (e) { console.error('bulkAddLeads exception:', e) }
    }
    try { await refreshLeads() } catch {}
    return inserted
  }

  const addActivity = async (leadId, type, note) => {
    const entry = { lead_id: leadId, type, note, user_id: session?.user?.id, created_at: new Date().toISOString() }
    // Daily dial tracker — every logged 'call' bumps today's count optimistically
    if (type === 'call') setDialsToday(d => d + 1)
    // Fire a DOM event so the per-agent ActionsCounter widget (on the Leads
    // page) can auto-bump its Dials row without a tight context coupling.
    try { window.dispatchEvent(new CustomEvent('crm:activity', { detail: { type, leadId } })) } catch {}
    try {
      const { data, error } = await supabase.from('activities').insert([entry]).select().single()
      if (error) {
        // Surface the failure loudly so silent drops never happen again
        console.error('[addActivity] insert FAILED for lead', leadId, 'type', type, '— error:', error)
        if (type === 'call') setDialsToday(d => Math.max(0, d - 1))  // roll back
        const saved = { ...entry, id: 'tmp-' + Date.now(), _failed: true }
        setActivities(prev => ({ ...prev, [leadId]: [saved, ...(prev[leadId] || [])] }))
        return saved
      }
      const saved = data || { ...entry, id: 'tmp-' + Date.now() }
      setActivities(prev => ({ ...prev, [leadId]: [saved, ...(prev[leadId] || [])] }))
      // Bump the last-activity card preview immediately so the Leads list
      // shows the latest action without a refresh round-trip.
      setLastActivityByLead(prev => ({
        ...prev,
        [leadId]: { type: saved.type, note: saved.note, created_at: saved.created_at },
      }))
      setRecentActivitiesByLead(prev => {
        const cur = prev[leadId] || []
        const next = [{ id: saved.id, type: saved.type, note: saved.note, created_at: saved.created_at }, ...cur].slice(0, 5)
        return { ...prev, [leadId]: next }
      })
      return saved
    } catch (e) {
      console.error('[addActivity] insert THREW for lead', leadId, 'type', type, '— exception:', e)
      if (type === 'call') setDialsToday(d => Math.max(0, d - 1))
      const saved = { ...entry, id: 'tmp-' + Date.now(), _failed: true }
      setActivities(prev => ({ ...prev, [leadId]: [saved, ...(prev[leadId] || [])] }))
      return saved
    }
  }

  // ── Daily dial tracker ─────────────────────────────────────────────────────
  // Counts 'call'-type activities created TODAY by the current user. Resets
  // naturally at midnight (the query window starts at local midnight). Each
  // dial click bumps the count optimistically; a full refresh runs on load.
  const [dialsToday, setDialsToday] = useState(0)
  const refreshDialsToday = async () => {
    if (!session?.user?.id) { setDialsToday(0); return }
    try {
      const start = new Date(); start.setHours(0, 0, 0, 0)
      const { count, error } = await supabase
        .from('activities')
        .select('*', { count: 'exact', head: true })
        .eq('type', 'call')
        .eq('user_id', session.user.id)
        .gte('created_at', start.toISOString())
      if (error) { console.error('[refreshDialsToday]', error); return }
      if (typeof count === 'number') setDialsToday(count)
    } catch (e) { console.error('[refreshDialsToday] threw', e) }
  }
  useEffect(() => {
    if (!session?.user) { setDialsToday(0); return }
    refreshDialsToday()
    refreshLastActivities()  // populate the Leads-list recent-activity preview
    // Re-check at the next local midnight so the counter rolls over live
    const now = new Date()
    const midnight = new Date(now); midnight.setHours(24, 0, 0, 0)
    const t = setTimeout(() => refreshDialsToday(), midnight.getTime() - now.getTime() + 1000)
    return () => clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session?.user?.id])

  // Delete a single activity by id. Optimistic — removes from cache first,
  // then deletes from Supabase. If the server rejects (RLS / not yours / etc.)
  // we re-fetch to restore truth.
  const deleteActivity = async (activityId, leadId) => {
    if (!activityId) return false
    // Optimistic local remove
    setActivities(prev => {
      const next = { ...prev }
      if (leadId && Array.isArray(next[leadId])) {
        next[leadId] = next[leadId].filter(a => a.id !== activityId)
      } else {
        // Unknown leadId — scan all buckets
        for (const k of Object.keys(next)) {
          next[k] = (next[k] || []).filter(a => a.id !== activityId)
        }
      }
      return next
    })
    try {
      const { error } = await supabase.from('activities').delete().eq('id', activityId)
      if (error) {
        console.error('[deleteActivity] failed for', activityId, error)
        // Re-fetch to restore truth
        if (leadId) {
          try {
            const { data } = await supabase.from('activities').select('*').eq('lead_id', leadId).order('created_at', { ascending: false })
            if (data) setActivities(prev => ({ ...prev, [leadId]: data }))
          } catch {}
        }
        return false
      }
      return true
    } catch (e) {
      console.error('[deleteActivity] threw for', activityId, e)
      return false
    }
  }

  // getLeadActivities: by default returns cached activities for snappy UI.
  // Pass { force: true } to bypass cache — used by lead-detail and drawer on
  // open so teammate activities (created since last open) are always visible.
  const getLeadActivities = async (leadId, opts = {}) => {
    const force = !!opts?.force
    if (!force && activities[leadId]) return activities[leadId]
    try {
      const { data, error } = await supabase.from('activities').select('*').eq('lead_id', leadId).order('created_at', { ascending: false })
      if (error) console.error('[getLeadActivities] fetch failed for lead', leadId, error)
      if (data) setActivities(prev => ({ ...prev, [leadId]: data }))
      return data || []
    } catch (e) {
      console.error('[getLeadActivities] threw for lead', leadId, e)
      return []
    }
  }

  // Combined user object — has both session.user fields (id, email) AND legacy display fields (name, role)
  const user = session?.user ? {
    ...session.user,
    name: profile?.full_name || (session.user.email ? session.user.email.split('@')[0] : 'Agent'),
    role: profile?.role || (session.user.email === 'murrayhealthadvising@gmail.com' ? 'admin' : 'agent'),
    agency: 'Murray Health Advising',
  } : null

  // Marketplace forwarding address — set per agent so they know what to give
  // USHA Lead Arena / Ringy / etc. Comes from profiles.lead_email.
  const leadEmail = profile?.lead_email || null

  // Per-agent campaign library — string array. Falls back to a sensible set
  // of defaults (the most common lead vendors) until the agent customizes.
  const DEFAULT_CAMPAIGNS = ['GoldBar', 'RedMedia', 'Dynasty', 'Exclusive', 'Performance']
  const campaigns = Array.isArray(profile?.campaigns) && profile.campaigns.length
    ? profile.campaigns
    : DEFAULT_CAMPAIGNS
  const saveCampaigns = async (next) => {
    const uid = session?.user?.id
    if (!uid) return
    const arr = Array.from(new Set((next || []).map(c => String(c).trim()).filter(Boolean)))
    setProfile(p => p ? { ...p, campaigns: arr } : p)
    try { await supabase.from('profiles').update({ campaigns: arr }).eq('user_id', uid) } catch (e) { console.error('saveCampaigns failed:', e) }
  }

  // Per-agent side-tag library — { tagName: { color, hidden } }. Drives the
  // color of chips on lead cards + lets the agent hide tags from the picker.
  const sideTagStyles = (profile?.side_tag_styles && typeof profile.side_tag_styles === 'object') ? profile.side_tag_styles : {}
  const setSideTagStyles = async (next) => {
    const uid = session?.user?.id
    if (!uid) return
    setProfile(p => p ? { ...p, side_tag_styles: next } : p)
    try { await supabase.from('profiles').update({ side_tag_styles: next }).eq('user_id', uid) } catch (e) { console.error('setSideTagStyles failed:', e) }
  }

  // Per-agent pipeline-card field toggles — picks which info shows on each
  // pipeline card. Stored as { call, phone, time_in_stage, local_time, zip,
  // comments, notes_preview, source, email } booleans on profile.pipeline_card_fields.
  // null/missing = use defaults.
  const PIPELINE_CARD_DEFAULTS = {
    call: true, phone: true, time_in_stage: true, local_time: true,
    state: true, zip: true, comments: true, runner: true,
    notes_preview: false, campaign: false, email: false, received_date: false,
  }
  const pipelineCardFields = { ...PIPELINE_CARD_DEFAULTS, ...(profile?.pipeline_card_fields || {}) }
  const setPipelineCardFields = async (next) => {
    const uid = session?.user?.id
    if (!uid) return
    const merged = { ...pipelineCardFields, ...next }
    setProfile(p => p ? { ...p, pipeline_card_fields: merged } : p)
    try { await supabase.from('profiles').update({ pipeline_card_fields: merged }).eq('user_id', uid) } catch (e) { console.error('setPipelineCardFields failed:', e) }
  }

  // Split-notes preference — boolean on profiles. Persisted per-user.
  const splitNotes = !!profile?.split_notes
  const setSplitNotes = async (next) => {
    const uid = session?.user?.id
    if (!uid) return
    setProfile(p => p ? { ...p, split_notes: !!next } : p)
    try { await supabase.from('profiles').update({ split_notes: !!next }).eq('user_id', uid) } catch {}
  }

  // PitchPrfct workflow automation — per-agent rules, stored as JSONB on
  // profiles.pitchprfct_rules. The email Worker reads this live: when a new
  // lead lands, it scans the lead's marketplace comments for a rule keyword
  // and enrolls the lead into the matched PitchPrfct workflow (or the default).
  // Shape: { rules: [{ id, keyword, workflowId, workflowName }],
  //          defaultWorkflowId, defaultWorkflowName, delayMinutes }
  const PITCHPRFCT_RULES_DEFAULT = { rules: [], defaultWorkflowId: '', defaultWorkflowName: '', delayMinutes: 0 }
  const pitchprfctRules = (profile?.pitchprfct_rules && typeof profile.pitchprfct_rules === 'object')
    ? { ...PITCHPRFCT_RULES_DEFAULT, ...profile.pitchprfct_rules }
    : PITCHPRFCT_RULES_DEFAULT
  const savePitchprfctRules = async (next) => {
    const uid = session?.user?.id
    if (!uid) return { ok: false, error: 'Not signed in' }
    const clean = {
      rules: Array.isArray(next?.rules) ? next.rules : [],
      defaultWorkflowId: next?.defaultWorkflowId || '',
      defaultWorkflowName: next?.defaultWorkflowName || '',
      delayMinutes: Math.max(0, parseInt(next?.delayMinutes, 10) || 0),
    }
    setProfile(p => p ? { ...p, pitchprfct_rules: clean } : p)
    try {
      const { error } = await supabase.from('profiles').update({ pitchprfct_rules: clean }).eq('user_id', uid)
      if (error) { console.error('savePitchprfctRules failed:', error); return { ok: false, error: error.message } }
      return { ok: true }
    } catch (e) { console.error('savePitchprfctRules threw:', e); return { ok: false, error: String(e) } }
  }

  // PitchPrfct delay queue — leads waiting out their delay window before the
  // Worker enrolls them. Loaded as a { leadId: { id, enroll_at } } map so cards
  // can show a live countdown + Cancel button. Refreshed on a 60s poll.
  const [pitchQueue, setPitchQueue] = useState({})
  const refreshPitchQueue = async () => {
    if (!session?.user?.id) { setPitchQueue({}); return }
    try {
      const { data, error } = await supabase
        .from('pitchprfct_queue')
        .select('id, lead_id, enroll_at, status')
        .eq('status', 'pending')
      if (error) { console.error('[pitchQueue] load failed:', error); return }
      const map = {}
      for (const row of (data || [])) map[row.lead_id] = { id: row.id, enroll_at: row.enroll_at }
      setPitchQueue(map)
    } catch (e) { console.error('[pitchQueue] load threw:', e) }
  }
  // Find the pending queue row for a lead by querying Supabase directly.
  // Used as a fallback when the local pitchQueue map is stale (e.g. the
  // countdown just popped up via realtime and the click handler was bound
  // BEFORE the pitchQueue state settled). Without this, the check-mark used
  // to silently no-op and require a full page refresh to work.
  const findPendingQueueRow = async (leadId) => {
    try {
      const { data, error } = await supabase
        .from('pitchprfct_queue')
        .select('id, lead_id, enroll_at, status')
        .eq('lead_id', leadId)
        .eq('status', 'pending')
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle()
      if (error) { console.error('[pitchQueue] findPendingQueueRow error:', error); return null }
      return data || null
    } catch (e) { console.error('[pitchQueue] findPendingQueueRow threw:', e); return null }
  }
  const cancelPitchQueue = async (leadId) => {
    // Try local state first; fall back to a Supabase lookup so the button
    // always works even before the pitchQueue map catches up.
    let row = pitchQueue[leadId]
    if (!row) row = await findPendingQueueRow(leadId)
    if (!row) return { ok: false, error: 'Not queued' }
    setPitchQueue(prev => { const n = { ...prev }; delete n[leadId]; return n })  // optimistic
    try {
      const { error } = await supabase
        .from('pitchprfct_queue')
        .update({ status: 'cancelled', updated_at: new Date().toISOString() })
        .eq('id', row.id)
      if (error) { console.error('[pitchQueue] cancel failed:', error); refreshPitchQueue(); return { ok: false, error: error.message } }
      return { ok: true }
    } catch (e) { console.error('[pitchQueue] cancel threw:', e); refreshPitchQueue(); return { ok: false, error: String(e) } }
  }
  // Bypass the wait — enroll now. Pulls the row's enroll_at to "now" so the
  // next cron pass (within ~1 min) picks it up. Status stays 'pending'.
  const bypassPitchQueue = async (leadId) => {
    // Same fallback as cancelPitchQueue — check Supabase directly if the
    // local pitchQueue map doesn't have this lead yet.
    let row = pitchQueue[leadId]
    if (!row) row = await findPendingQueueRow(leadId)
    if (!row) return { ok: false, error: 'Not queued' }
    const nowIso = new Date().toISOString()
    setPitchQueue(prev => prev[leadId] ? { ...prev, [leadId]: { ...prev[leadId], enroll_at: nowIso } } : { ...prev, [leadId]: { id: row.id, enroll_at: nowIso } })  // optimistic — insert if missing
    try {
      const { error } = await supabase
        .from('pitchprfct_queue')
        .update({ enroll_at: nowIso, updated_at: nowIso })
        .eq('id', row.id)
      if (error) { console.error('[pitchQueue] bypass failed:', error); refreshPitchQueue(); return { ok: false, error: error.message } }
      return { ok: true }
    } catch (e) { console.error('[pitchQueue] bypass threw:', e); refreshPitchQueue(); return { ok: false, error: String(e) } }
  }
  useEffect(() => {
    if (!session?.user) { setPitchQueue({}); return }
    refreshPitchQueue()
    // Background fallback poll — every 60s catches anything the realtime
    // subscription might have missed (network blip, channel disconnect).
    const iv = setInterval(refreshPitchQueue, 60000)
    // Realtime subscription: when the worker enqueues / cron updates / agent
    // cancels a row, we refresh immediately instead of waiting up to 60s for
    // the next poll. This fixes the "no countdown badge for ~1 min" bug where
    // a brand-new lead was already queued but the UI hadn't refreshed yet.
    let ch = null
    try {
      ch = supabase
        .channel(`pitchprfct_queue:${session.user.id}`)
        .on('postgres_changes', {
          event: '*',
          schema: 'public',
          table: 'pitchprfct_queue',
          filter: `user_id=eq.${session.user.id}`,
        }, () => { refreshPitchQueue() })
        .subscribe()
    } catch (e) { console.warn('[pitchQueue] realtime subscribe failed:', e) }
    return () => {
      clearInterval(iv)
      if (ch) { try { supabase.removeChannel(ch) } catch {} }
    }
  }, [session?.user?.id])

  // Commission structure — per-agent JSONB on profiles. Stored shape:
  //   { default_advance, products: [{ key, name, comm_pct, advance_months, half, association }] }
  // For backwards compatibility, also accepts a legacy array of products.
  //
  // localStorage mirror: the `commission_presets` column may not exist yet on
  // every Supabase deployment. If the server update fails (404/no column/RLS),
  // we fall back to localStorage so the agent's structure still persists across
  // reloads on the same device — better than silently reverting to defaults.
  const COMM_LS_KEY = (uid) => `infinite_crm_commission_${uid}`
  const readLocalCommission = (uid) => {
    if (!uid) return null
    try { const v = localStorage.getItem(COMM_LS_KEY(uid)); return v ? JSON.parse(v) : null } catch { return null }
  }
  const writeLocalCommission = (uid, val) => {
    if (!uid) return
    try { localStorage.setItem(COMM_LS_KEY(uid), JSON.stringify(val)) } catch {}
  }
  const commissionPresets = profile?.commission_presets ?? readLocalCommission(session?.user?.id) ?? null
  const saveCommissionPresets = async (next) => {
    const uid = session?.user?.id
    if (!uid) return { ok: false, error: 'Not signed in' }
    // 1) Mirror locally first so even a server failure doesn't lose the user's work
    writeLocalCommission(uid, next)
    setProfile(p => p ? { ...p, commission_presets: next } : p)
    // 2) Try to persist to Supabase
    try {
      const { error } = await supabase.from('profiles').update({ commission_presets: next }).eq('user_id', uid)
      if (error) { console.error('saveCommissionPresets failed:', error); return { ok: false, error: error.message } }
      return { ok: true }
    } catch (e) {
      console.error('saveCommissionPresets exception:', e)
      return { ok: false, error: e?.message || String(e) }
    }
  }

  // Commission entries — each saved deal. { id, user_id, customer_name, sold_at, items, totals }
  const [commissionEntries, setCommissionEntries] = useState([])
  const refreshCommissionEntries = async () => {
    if (!session?.user) return
    try {
      const { data } = await supabase.from('commission_entries').select('*').order('sold_at', { ascending: false })
      if (Array.isArray(data)) setCommissionEntries(data)
    } catch {}
  }
  useEffect(() => {
    if (!session?.user) { setCommissionEntries([]); return }
    refreshCommissionEntries()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session?.user?.id])
  const addCommissionEntry = async (entry) => {
    const uid = session?.user?.id
    if (!uid) return null
    const row = {
      user_id: uid,
      customer_name: entry.customer_name || null,
      sold_at: entry.sold_at || new Date().toISOString(),
      items: entry.items || [],
      totals: entry.totals || {},
    }
    try {
      const { data } = await supabase.from('commission_entries').insert([row]).select().single()
      if (data) { setCommissionEntries(prev => [data, ...prev]); return data }
    } catch (e) { console.error('addCommissionEntry failed:', e) }
    return null
  }
  const deleteCommissionEntry = async (id) => {
    setCommissionEntries(prev => prev.filter(e => e.id !== id))
    try { await supabase.from('commission_entries').delete().eq('id', id) } catch {}
  }

  // Lead reminders (Today page) — { id, user_id, lead_id, kind, due_at, note, done_at }
  const [reminders, setReminders] = useState([])
  const refreshReminders = async () => {
    if (!session?.user) return
    try {
      const { data } = await supabase.from('lead_reminders').select('*').order('due_at', { ascending: true })
      if (Array.isArray(data)) setReminders(data)
    } catch {}
  }
  useEffect(() => {
    if (!session?.user) { setReminders([]); return }
    refreshReminders()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session?.user?.id, profile?.role, profile?.lead_agent_id])

  const addReminder = async ({ lead_id, kind, due_at, end_at, note, all_day }) => {
    const uid = (profile?.role === 'runner' && profile?.lead_agent_id) ? profile.lead_agent_id : session?.user?.id
    if (!uid) return null
    const row = {
      user_id: uid,
      lead_id: lead_id || null,
      kind: kind || 'call',
      due_at: due_at || null,
      // end_at is optional — used for multi-day / spanning appointments. Column
      // added by MIGRATE_LEAD_REMINDERS_END_AT.sql (safe if it already exists).
      // If your DB doesn't have the column yet, Supabase drops the extra key.
      ...(end_at ? { end_at } : {}),
      // Day-only vs timed (MIGRATE_REMINDER_ALL_DAY.sql). Omitted when not given.
      ...(typeof all_day === 'boolean' ? { all_day }
          // Auto retention / birthday / ACA reminders are always day-only.
          : /^\[(R[+-]?\d+|BDAY|ACA-PAY)\]/.test(note || '') ? { all_day: true } : {}),
      note: note || null,
    }
    try {
      let { data, error } = await supabase.from('lead_reminders').insert([row]).select().single()
      // If the all_day column hasn't been added yet, save without it rather
      // than losing the reminder.
      if (error && 'all_day' in row && /all_day/.test(error.message || '')) {
        const { all_day: _drop, ...rest } = row
        ;({ data, error } = await supabase.from('lead_reminders').insert([rest]).select().single())
      }
      if (data) {
        setReminders(prev => [...prev, data].sort((a, b) => new Date(a.due_at || 0) - new Date(b.due_at || 0)))
        // Fire-and-forget Google Calendar sync so reminders land on Nic's
        // phone/laptop calendar automatically. Only if he's connected GCal
        // in Settings. Failures never block the reminder itself.
        if (data.due_at && isGcalConnected()) {
          try {
            // Look up the lead for a nicer title, best-effort.
            const lead = (Array.isArray(leads) ? leads : []).find(l => l.id === data.lead_id)
            const leadName = lead
              ? ([lead.first_name, lead.last_name].filter(Boolean).join(' ').trim() || lead.name || lead.phone || '')
              : ''
            // Strip our internal [Rx] / [ACA-PAY] / [BDAY] markers from the
            // note before it hits Google Calendar (they look like noise there).
            const cleanNote = String(data.note || '').replace(/^\[(R[+-]?\d+|ACA-PAY|BDAY)\]\s*/, '').trim()
            const kindLabel = { call: 'Call', appt: 'Appt', task: 'Task' }[data.kind] || 'Reminder'
            const title = `${kindLabel}${leadName ? `: ${leadName}` : ''}${cleanNote ? ` — ${cleanNote}` : ''}`
            // Random hour 9a-4p if the reminder was saved as day-based (10:00
            // sharp is our day-mode anchor). Keeps calendar visually varied so
            // stacked reminders on the same day don't collide at a single hour.
            let startsAt = data.due_at
            try {
              const d = new Date(data.due_at)
              const isDayMode = d.getMinutes() === 0 && d.getHours() === 10
              if (isDayMode) {
                const hour = 9 + Math.floor(Math.random() * 8)  // 9..16
                const minute = Math.floor(Math.random() * 12) * 5  // 0..55 in 5s
                d.setHours(hour, minute, 0, 0)
                startsAt = d.toISOString()
              }
            } catch {}
            createCalendarEvent({
              title,
              startsAt,
              durationMinutes: 15,
              details: cleanNote + (leadName ? `\n\nLead: ${leadName}` : ''),
            }).catch(e => console.warn('[gcal] add-reminder sync failed:', e))
          } catch (e) { console.warn('[gcal] add-reminder sync setup failed:', e) }
        }
        return data
      }
    } catch (e) { console.error('addReminder failed:', e) }
    return null
  }

  // Full update — used by the calendar drag-to-reschedule and by the reminder
  // edit form. Accepts a partial patch and returns the updated row.
  const updateReminder = async (id, patch) => {
    if (!id || !patch) return null
    // Optimistic update first
    setReminders(prev => prev.map(r => r.id === id ? { ...r, ...patch } : r))
    try {
      let { data, error } = await supabase.from('lead_reminders').update(patch).eq('id', id).select().single()
      if (error && 'all_day' in patch && /all_day/.test(error.message || '')) {
        const { all_day: _drop, ...rest } = patch
        ;({ data, error } = await supabase.from('lead_reminders').update(rest).eq('id', id).select().single())
      }
      if (data) setReminders(prev => prev.map(r => r.id === id ? { ...data, ...('all_day' in patch && data.all_day === undefined ? { all_day: patch.all_day } : {}) } : r))
      return data
    } catch (e) {
      console.error('updateReminder failed:', e)
      // Roll back by re-fetching
      try { refreshReminders() } catch {}
      return null
    }
  }

  const completeReminder = async (id) => {
    const now = new Date().toISOString()
    setReminders(prev => prev.map(r => r.id === id ? { ...r, done_at: now } : r))
    try { await supabase.from('lead_reminders').update({ done_at: now }).eq('id', id) } catch {}
  }
  const uncompleteReminder = async (id) => {
    setReminders(prev => prev.map(r => r.id === id ? { ...r, done_at: null } : r))
    try { await supabase.from('lead_reminders').update({ done_at: null }).eq('id', id) } catch {}
  }
  const snoozeReminder = async (id, due_at) => {
    setReminders(prev => prev.map(r => r.id === id ? { ...r, due_at } : r))
    try { await supabase.from('lead_reminders').update({ due_at }).eq('id', id) } catch {}
  }
  const deleteReminder = async (id) => {
    setReminders(prev => prev.filter(r => r.id !== id))
    try { await supabase.from('lead_reminders').delete().eq('id', id) } catch {}
  }

  // Permission helpers for the 'runner' role — they work UNDER a specific
  // lead agent and see/edit that agent's leads but can't delete or admin.
  const isRunner = profile?.role === 'runner'
  const isAdmin = profile?.role === 'admin'
  const isAgent = !isRunner && !!profile  // admin or agent
  // The user_id whose leads we should be operating on. For runners this is
  // their lead_agent_id; for everyone else it's their own id.
  const effectiveAgentId = isRunner && profile?.lead_agent_id
    ? profile.lead_agent_id
    : session?.user?.id
  const can = {
    deleteLeads:      isAdmin || isAgent,
    addLeads:         isAdmin || isAgent,
    manageTags:       isAdmin,
    accessAdmin:      isAdmin,
    bulkActions:      isAdmin || isAgent,
    editLeads:        true,  // runners can edit notes, stage, etc.
  }

  // Stats supporting BOTH `stage` (legacy) and `status` (new) schemas
  const safeArr = Array.isArray(leads) ? leads : []
  const stats = {
    total: safeArr.length,
    today: safeArr.filter(l => { try { return new Date(l.created_at).toDateString() === new Date().toDateString() } catch { return false } }).length,
    interested: safeArr.filter(l => leadStatusOf(l) === 'Interested').length,
    apt: safeArr.filter(l => leadStatusOf(l) === 'Apt').length,
    aptsScheduled: safeArr.filter(l => leadStatusOf(l) === 'Apt').length,
    sold: safeArr.filter(l => leadStatusOf(l) === 'Sold').length,
    ghosted: safeArr.filter(l => leadStatusOf(l) === 'Ghosted').length,
  }

  return (
    <AppContext.Provider value={{
      leads, setLeads, activities, setActivities, tags, setTags,
      loading, setLoading, loadError, setLoadError, authLoading, session, user, profile, stats,
      sidebarOpen, setSidebarOpen,
      // helpers
      getTag, signOut, refreshLeads,
      addLead, bulkAddLeads, updateLead, updateLeadStage,
      deleteLead, deleteLeads, deleteAllLeadsForUser, restoreLead, listTrashedLeads,
      addActivity, getLeadActivities, deleteActivity,
      lastActivityByLead, recentActivitiesByLead, refreshLastActivities,
      dialsToday, refreshDialsToday,
      addTag, updateTag, deleteTag, reorderTags,
      // sold-prompt globals
      pendingSoldLeadId, setPendingSoldLeadId,
      // role + permission helpers
      isAdmin, isRunner, isAgent, can, effectiveAgentId,
      // user preferences
      splitNotes, setSplitNotes,
      commissionPresets, saveCommissionPresets,
      leadEmail,
      pipelineCardFields, setPipelineCardFields,
      sideTagStyles, setSideTagStyles,
      campaigns, saveCampaigns,
      pitchprfctRules, savePitchprfctRules,
      pitchQueue, refreshPitchQueue, cancelPitchQueue, bypassPitchQueue,
      // reminders (Today page)
      reminders, refreshReminders, addReminder, updateReminder, completeReminder, uncompleteReminder, snoozeReminder, deleteReminder,
      // commission entries (Calculator weekly tracker)
      commissionEntries, refreshCommissionEntries, addCommissionEntry, deleteCommissionEntry,
    }}>
      {children}
    </AppContext.Provider>
  )
}

export function useApp() {
  const ctx = useContext(AppContext)
  if (!ctx) throw new Error('useApp must be used within AppProvider')
  return ctx
}
