import { useState, useMemo, useRef, useEffect, useCallback } from 'react'
import { useNavigate } from 'react-router-dom'
import { useApp } from '../context/AppContext'
import { Search, Phone, Mail, Copy, Check, Ban, ShieldOff, StickyNote, PhoneCall, X, Plus, Zap, Loader2 } from 'lucide-react'
import { displayPhone, copyPhoneValue } from '../lib/phone'
import { haptic } from '../lib/haptics'
import VirtualList from '../lib/virtualList'
import RecentlyWorkedBar from '../components/RecentlyWorkedBar'
import PitchCountdown from '../components/PitchCountdown'

// Mobile-first "zoomed out" lead browser. On a phone the agent wants to
// look someone up, see where they stand, call them or enroll them, maybe
// jot a note — not drag pipeline columns.
//
// Each row shows (always): stage pill, campaign/source, PP countdown when
// one is active, the most recent note, and the standard contact info.
// Tap to expand for Call / Opt out / Note / Enroll / Copy actions.

export default function MobileLeads() {
  const { leads, updateLead, user, tags, getTag } = useApp()
  const navigate = useNavigate()
  const [search, setSearch] = useState('')
  const [expandedId, setExpandedId] = useState(null)
  const [quickNoteFor, setQuickNoteFor] = useState(null)
  const [enrollFor, setEnrollFor] = useState(null)
  const scrollRef = useRef(null)
  const safeLeads = Array.isArray(leads) ? leads : []
  const safeTags  = Array.isArray(tags)  ? tags  : []

  const filtered = useMemo(() => {
    const q = search.toLowerCase().trim()
    if (!q) return safeLeads
    const digits = search.replace(/\D/g, '')
    return safeLeads.filter(l => {
      const hay = `${l.first_name || ''} ${l.last_name || ''} ${l.email || ''} ${l.city || ''} ${l.state || ''} ${l.campaign || ''} ${l.source || ''}`.toLowerCase()
      if (hay.includes(q)) return true
      if (digits.length >= 3) {
        const phoneDigits = String(l.phone || '').replace(/\D/g, '')
        if (phoneDigits.includes(digits)) return true
      }
      return false
    })
  }, [search, safeLeads])

  return (
    <div className="flex flex-col h-full" style={{ background: '#080B0F' }}>
      {/* Sticky search header */}
      <div className="flex-shrink-0 px-3 pt-3 pb-2 border-b border-[#1A2130]" style={{ background: '#0D1117' }}>
        <div className="relative">
          <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-[#5A6A7A] pointer-events-none" />
          <input value={search} onChange={e => setSearch(e.target.value)}
            placeholder="Search name, phone, email…"
            className="w-full pl-10 pr-10 py-3 rounded-xl text-base text-white bg-[#080B0F] border border-[#1A2130] focus:outline-none focus:border-[#00E5C340]"
            style={{ fontSize: 16 }} />
          {search && (
            <button onClick={() => setSearch('')}
              className="absolute right-3 top-1/2 -translate-y-1/2 p-1.5 rounded text-[#5A6A7A] hover:text-white">
              <X size={14} />
            </button>
          )}
        </div>
        <p className="text-[10px] text-[#5A6A7A] font-mono mt-1.5 px-1">
          {filtered.length} of {safeLeads.length} leads
        </p>
      </div>

      <div className="flex-shrink-0 pt-2" style={{ background: '#080B0F' }}>
        <RecentlyWorkedBar />
      </div>

      <div ref={scrollRef} className="flex-1 overflow-y-auto overflow-x-hidden">
        <VirtualList
          scrollRef={scrollRef}
          items={filtered}
          itemHeight={expandedId ? 260 : 150}
          overscan={6}
          spacerGap={0}
          renderItem={(lead) => (
            <MobileLeadRow key={lead.id} lead={lead}
              tags={safeTags} getTag={getTag}
              expanded={expandedId === lead.id}
              onToggle={() => setExpandedId(x => x === lead.id ? null : lead.id)}
              onOpen={() => navigate(`/leads/${lead.id}`)}
              onQuickNote={() => setQuickNoteFor(lead.id)}
              onEnroll={() => setEnrollFor(lead.id)}
              updateLead={updateLead}
              userId={user?.id} />
          )} />
        {filtered.length === 0 && (
          <div className="py-16 text-center text-[#5A6A7A] text-sm">
            {safeLeads.length === 0 ? 'No leads yet' : `No leads match "${search}"`}
          </div>
        )}
      </div>

      {quickNoteFor && <QuickNoteSheet leadId={quickNoteFor} onClose={() => setQuickNoteFor(null)} />}
      {enrollFor && <EnrollSheet leadId={enrollFor} onClose={() => setEnrollFor(null)} />}
    </div>
  )
}

// ────────────────────────────────────────────────────────────────────────────
// One lead row. Always visible: stage pill, name + opt-out badge, source
// pill, PP countdown pill (when queued), phone/state/zip, email, latest
// note preview. On expand: Call / Opt out / Note / Enroll / Copy pills.
// ────────────────────────────────────────────────────────────────────────────
function MobileLeadRow({ lead, tags, getTag, expanded, onToggle, onOpen, onQuickNote, onEnroll, updateLead, userId }) {
  const name = `${lead.first_name || ''} ${lead.last_name || ''}`.trim() || '—'
  const initials = (name === '—' ? '?' : name.split(' ').map(s => s[0]).slice(0, 2).join('')).toUpperCase()
  const phoneStr = displayPhone(lead.phone)
  const isOptedOut = lead.opted_out === true

  // Stage lookup — resolve to a tag so we can use the same label + color as the Pipeline uses.
  const stageIdResolved = lead.stage || 'not-started'
  const stageTag = (typeof getTag === 'function' ? getTag(stageIdResolved) : null)
    || tags.find(t => t.id === stageIdResolved) || tags[0] || null
  const stageLabel = stageTag?.label || stageIdResolved
  const stageColor = stageTag?.color || '#8899AA'

  const campaign = (lead.campaign || lead.source || '').toString().trim()

  // Latest note preview — show the last non-empty line of lead.notes so
  // the agent sees "left vm" / "called back at 3" without expanding.
  const notesText = (lead.notes || '').trim()
  const latestNoteLine = notesText
    ? (notesText.split('\n').filter(l => l.trim()).pop() || '')
    : ''

  const [copiedField, setCopiedField] = useState('')
  const copy = async (field, value) => {
    if (!value) return
    try {
      await navigator.clipboard.writeText(value)
      haptic.tap()
      setCopiedField(field)
      setTimeout(() => setCopiedField(f => f === field ? '' : f), 1400)
    } catch {}
  }

  const toggleOptOut = async (e) => {
    e.stopPropagation()
    const next = !isOptedOut
    const msg = next
      ? `Opt ${name} out? No more auto-texts and in-flight PP workflows stop.`
      : `Un-opt-out ${name}? (Will not auto re-enroll.)`
    if (!confirm(msg)) return
    haptic.confirm()
    if (typeof updateLead === 'function') {
      try { await updateLead(lead.id, { opted_out: next }) } catch {}
    }
    if (next) {
      const WORKER_URL = (import.meta.env.VITE_CRM_WORKER_URL
        || 'https://infinite-crm-webhook.murrayhealthadvising.workers.dev').replace(/\/+$/, '')
      try {
        await fetch(`${WORKER_URL}/pp-unenroll`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            agent_id: lead.user_id || lead.agent_id || userId,
            lead_id: lead.id,
            phone: lead.phone,
          }),
        })
      } catch {}
    }
  }

  return (
    <div className="px-3 py-2.5 border-b border-[#1A2130] active:bg-[#1A2130] transition-colors"
      onClick={onToggle}>
      <div className="flex items-start gap-3">
        <div className="w-10 h-10 rounded-full flex items-center justify-center text-sm font-bold flex-shrink-0 mt-0.5"
          style={{
            background: isOptedOut ? '#EF444420' : stageColor + '30',
            color:      isOptedOut ? '#EF4444'   : stageColor,
          }}>
          {initials}
        </div>

        <div className="flex-1 min-w-0">
          {/* Row 1: name + stage pill + opt-out badge */}
          <div className="flex items-center gap-2 flex-wrap">
            <p className="text-[15px] font-semibold text-white truncate">{name}</p>
            <span className="inline-flex items-center text-[9px] font-mono uppercase tracking-wider px-1.5 py-0.5 rounded flex-shrink-0"
              style={{ background: stageColor + '15', color: stageColor, border: `1px solid ${stageColor}40` }}>
              {stageLabel}
            </span>
            {isOptedOut && (
              <span className="inline-flex items-center gap-0.5 text-[9px] font-mono px-1 py-0.5 rounded flex-shrink-0"
                style={{ background: '#EF444415', color: '#EF4444', border: '1px solid #EF444440' }}>
                <ShieldOff size={8} /> Out
              </span>
            )}
          </div>

          {/* Row 2: source pill + PP countdown */}
          <div className="flex items-center gap-2 mt-1 flex-wrap">
            {campaign && (
              <span className="text-[10px] font-mono px-1.5 py-0.5 rounded"
                style={{ background: '#1A2130', color: '#8AB4F8', border: '1px solid #2A3547' }}>
                {campaign}
              </span>
            )}
            {/* Countdown — only renders when the lead is queued for PP auto-text */}
            <PitchCountdown leadId={lead.id} />
          </div>

          {/* Row 3: phone + state + email */}
          <div className="flex items-center gap-2 text-[12px] text-[#8899AA] font-mono mt-1 min-w-0">
            {phoneStr && <span className="truncate">{phoneStr}</span>}
            {lead.state && <span className="flex-shrink-0">· {lead.state}{lead.zip ? ` ${lead.zip}` : ''}</span>}
          </div>
          {lead.email && (
            <p className="text-[11px] text-[#5A6A7A] truncate mt-0.5">{lead.email}</p>
          )}

          {/* Latest note preview — only when a note exists, truncated. Lets the
              agent see "left vm" / "called back at 3" without opening. */}
          {latestNoteLine && !expanded && (
            <p className="text-[11px] text-[#C0D0E0] truncate mt-1 flex items-center gap-1">
              <StickyNote size={9} className="text-[#F59E0B] flex-shrink-0" />
              <span className="truncate">{latestNoteLine}</span>
            </p>
          )}
        </div>
      </div>

      {expanded && (
        <>
          {/* Latest note (full) in expanded view, not truncated — agent gets
              the context before deciding what to do. */}
          {notesText && (
            <div className="mt-2 ml-13 pl-0 p-2 rounded-md border border-[#1A2130]"
              style={{ background: '#080B0F' }}>
              <p className="text-[9px] font-mono uppercase tracking-wider text-[#5A6A7A] mb-1">Latest note</p>
              <p className="text-[12px] text-[#C0D0E0] whitespace-pre-wrap">{notesText.slice(-600)}</p>
            </div>
          )}

          {/* Action row — Call hero + 3 utility buttons */}
          <div className="mt-3 flex items-center gap-2" onClick={e => e.stopPropagation()}>
            {lead.phone && (
              <a href={`tel:${lead.phone}`} onClick={() => haptic.tap()}
                className="flex-1 flex items-center justify-center gap-2 py-3 rounded-xl text-sm font-bold text-black"
                style={{ background: 'linear-gradient(135deg, #00E5C3, #3B82F6)' }}>
                <PhoneCall size={16} /> Call
              </a>
            )}
            <button onClick={toggleOptOut}
              className="flex items-center justify-center px-3 py-3 rounded-xl text-xs font-semibold border"
              style={{
                background: isOptedOut ? '#EF444415' : '#1A2130',
                color:      isOptedOut ? '#EF4444'   : '#8899AA',
                borderColor: isOptedOut ? '#EF444440' : '#1A2130',
              }}
              title={isOptedOut ? 'Opted out — tap to resume' : 'Opt out (stops auto-text + unenrolls PP)'}>
              <Ban size={14} />
            </button>
            <button onClick={() => onQuickNote()}
              className="flex items-center justify-center px-3 py-3 rounded-xl text-xs font-semibold border border-[#1A2130] text-[#F59E0B]"
              title="Quick note">
              <StickyNote size={14} />
            </button>
            <button onClick={() => onEnroll()}
              className="flex items-center justify-center px-3 py-3 rounded-xl text-xs font-semibold border border-[#1A2130] text-[#A78BFA]"
              title="Enroll in a PitchPrfct workflow">
              <Zap size={14} />
            </button>
            <button onClick={onOpen}
              className="flex items-center justify-center px-3 py-3 rounded-xl text-xs font-semibold border border-[#1A2130] text-[#8899AA]"
              title="Open full detail">
              →
            </button>
          </div>

          {/* Copy pills */}
          <div className="mt-2 flex items-center gap-2 flex-wrap" onClick={e => e.stopPropagation()}>
            {name !== '—' && (
              <CopyPill label="Name" active={copiedField === 'name'}
                onCopy={() => copy('name', name)} />
            )}
            {lead.phone && (
              <CopyPill label="Phone" active={copiedField === 'phone'}
                onCopy={() => copy('phone', copyPhoneValue(lead.phone) || lead.phone)} />
            )}
            {lead.email && (
              <CopyPill label="Email" active={copiedField === 'email'}
                onCopy={() => copy('email', lead.email)} />
            )}
          </div>
        </>
      )}
    </div>
  )
}

function CopyPill({ label, active, onCopy }) {
  return (
    <button onClick={onCopy}
      className="flex items-center gap-1.5 text-[11px] px-2.5 py-1.5 rounded-full border transition-colors"
      style={{
        background: active ? '#00E5C315' : '#0D1117',
        color:      active ? '#00E5C3'   : '#8899AA',
        borderColor: active ? '#00E5C340' : '#1A2130',
      }}>
      {active ? <Check size={11} /> : <Copy size={11} />}
      {label}
    </button>
  )
}

// ────────────────────────────────────────────────────────────────────────────
// Quick-note bottom sheet. Appends a timestamped block to lead.notes so
// repeated quick notes build up as a log instead of overwriting.
// ────────────────────────────────────────────────────────────────────────────
function QuickNoteSheet({ leadId, onClose }) {
  const { leads, updateLead } = useApp()
  const lead = (Array.isArray(leads) ? leads : []).find(l => l.id === leadId)
  const [note, setNote] = useState('')
  const [saving, setSaving] = useState(false)
  const [savedMsg, setSavedMsg] = useState('')
  const inputRef = useRef(null)
  useEffect(() => { setTimeout(() => inputRef.current?.focus(), 80) }, [])

  const save = async () => {
    const v = note.trim()
    if (!v || !lead || saving) return
    setSaving(true)
    // Append cleanly to the main notes field — same bucket the desktop
    // card writes to, no timestamp headers (those made it feel like an
    // activity log instead of notes). Existing notes get a single blank
    // line separator; empty notes start fresh.
    const existing = (lead.notes || '').trim()
    const next = existing ? `${existing}\n\n${v}` : v
    try {
      await updateLead(leadId, { notes: next })
      haptic.tap()
      setSavedMsg('Saved to notes')
      setTimeout(() => onClose(), 400)
    } catch (e) {
      console.error('[quick-note] save failed', e)
    } finally { setSaving(false) }
  }

  const name = lead ? `${lead.first_name || ''} ${lead.last_name || ''}`.trim() : ''

  return (
    <div className="fixed inset-0 z-50 flex items-end" onClick={onClose}>
      <div className="absolute inset-0 bg-black/60" />
      <div className="relative w-full rounded-t-2xl border-t border-[#1A2130] p-4"
        style={{ background: '#0E1318', paddingBottom: 'calc(1.5rem + env(safe-area-inset-bottom, 0px))' }}
        onClick={e => e.stopPropagation()}>
        <div className="flex items-center justify-between mb-2">
          <div>
            <p className="text-[10px] font-mono uppercase tracking-wider text-[#5A6A7A]">Quick note</p>
            <p className="text-sm font-semibold text-white truncate">{name}</p>
          </div>
          <button onClick={onClose} className="p-2 text-[#5A6A7A]">
            <X size={16} />
          </button>
        </div>
        <textarea ref={inputRef} value={note} onChange={e => setNote(e.target.value)}
          rows={5} placeholder="What happened? (vm, texted back, said call later, etc.)"
          className="w-full px-3 py-3 rounded-xl text-base text-white border border-[#1A2130] bg-[#080B0F] outline-none focus:border-[#00E5C340]"
          style={{ fontSize: 16, minHeight: 140 }} />
        {savedMsg && (
          <p className="text-[11px] text-emerald-400 mt-2 flex items-center gap-1">
            <Check size={11} /> {savedMsg}
          </p>
        )}
        <div className="mt-3 flex gap-2">
          <button onClick={onClose}
            className="px-4 py-3 rounded-xl text-sm text-[#8899AA] border border-[#1A2130]">
            Cancel
          </button>
          <button onClick={save} disabled={!note.trim() || saving}
            className="flex-1 flex items-center justify-center gap-2 py-3 rounded-xl text-sm font-bold text-black disabled:opacity-40"
            style={{ background: 'linear-gradient(135deg, #00E5C3, #3B82F6)' }}>
            {saving ? <Loader2 size={14} className="animate-spin" /> : <Plus size={14} />}
            {saving ? 'Saving…' : 'Save to lead'}
          </button>
        </div>
      </div>
    </div>
  )
}

// ────────────────────────────────────────────────────────────────────────────
// Enroll bottom sheet — picks a workflow, fires /pp-enroll-manual. Same
// server-side flow the ManualEnrollButton uses on desktop; just a mobile-
// friendly UI.
// ────────────────────────────────────────────────────────────────────────────
function EnrollSheet({ leadId, onClose }) {
  const { leads } = useApp()
  const lead = (Array.isArray(leads) ? leads : []).find(l => l.id === leadId)
  const [workflows, setWorkflows] = useState(null)
  const [error, setError] = useState(null)
  const [busyId, setBusyId] = useState(null)
  const [success, setSuccess] = useState(null)
  const agentId = lead?.user_id || lead?.agent_id

  const WORKER_URL = (import.meta.env.VITE_CRM_WORKER_URL
    || 'https://infinite-crm-webhook.murrayhealthadvising.workers.dev').replace(/\/+$/, '')

  useEffect(() => {
    if (!agentId) return
    let cancelled = false
    fetch(`${WORKER_URL}/pp-workflows?agent_id=${encodeURIComponent(agentId)}`)
      .then(async r => ({ ok: r.ok, j: await r.json().catch(() => ({})) }))
      .then(({ ok, j }) => {
        if (cancelled) return
        if (!ok) { setError(j?.error || 'Failed to load workflows'); return }
        const rows = (j && j.data && (j.data.rows || j.data)) || j.rows || (Array.isArray(j) ? j : [])
        setWorkflows(Array.isArray(rows) ? rows : [])
      })
      .catch(e => { if (!cancelled) setError(String(e)) })
    return () => { cancelled = true }
  }, [agentId])

  const enroll = async (wf) => {
    if (!wf?.id || !agentId || busyId) return
    setBusyId(wf.id); setError(null)
    try {
      const r = await fetch(`${WORKER_URL}/pp-enroll-manual`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          agent_id: agentId, lead_id: leadId,
          workflow_id: wf.id, workflow_name: wf.name || '',
        }),
      })
      const j = await r.json().catch(() => ({}))
      if (!r.ok || !j.ok) { setError(j.error || `HTTP ${r.status}`); return }
      haptic.confirm()
      setSuccess(wf.name || 'workflow')
      setTimeout(() => onClose(), 900)
    } catch (e) { setError(String(e)) }
    finally { setBusyId(null) }
  }

  const name = lead ? `${lead.first_name || ''} ${lead.last_name || ''}`.trim() : ''

  return (
    <div className="fixed inset-0 z-50 flex items-end" onClick={onClose}>
      <div className="absolute inset-0 bg-black/60" />
      <div className="relative w-full rounded-t-2xl border-t border-[#1A2130] max-h-[80vh] flex flex-col"
        style={{ background: '#0E1318', paddingBottom: 'env(safe-area-inset-bottom, 0px)' }}
        onClick={e => e.stopPropagation()}>
        <div className="flex items-center justify-between p-4 border-b border-[#1A2130]">
          <div>
            <p className="text-[10px] font-mono uppercase tracking-wider text-[#A78BFA]">Enroll in workflow</p>
            <p className="text-sm font-semibold text-white truncate">{name}</p>
          </div>
          <button onClick={onClose} className="p-2 text-[#5A6A7A]"><X size={16} /></button>
        </div>

        <div className="flex-1 overflow-y-auto">
          {workflows === null && !error && (
            <p className="p-4 text-xs text-[#5A6A7A]"><Loader2 size={11} className="inline animate-spin mr-1" /> Loading workflows…</p>
          )}
          {error && (
            <p className="p-4 text-xs text-[#EF4444]">{error}</p>
          )}
          {success && (
            <div className="p-4 text-sm text-emerald-400 flex items-center gap-2">
              <Check size={14} /> Enrolled in "{success}"
            </div>
          )}
          {workflows && workflows.length === 0 && !error && (
            <p className="p-4 text-xs text-[#5A6A7A]">No workflows found. Add a PitchPrfct key in Settings.</p>
          )}
          {!success && workflows && workflows.map(wf => {
            const paused = wf.status && String(wf.status).toLowerCase() !== 'active'
            return (
              <button key={wf.id} onClick={() => enroll(wf)} disabled={!!busyId || paused}
                className="w-full flex items-center justify-between gap-3 px-4 py-3 border-b border-[#1A2130] text-left disabled:opacity-40">
                <span className="text-sm text-white truncate">{wf.name || '(unnamed)'}</span>
                <span className="text-[11px] text-[#5A6A7A] flex-shrink-0 font-mono">
                  {busyId === wf.id ? 'enrolling…' : paused ? 'paused' : 'enroll →'}
                </span>
              </button>
            )
          })}
        </div>
      </div>
    </div>
  )
}
