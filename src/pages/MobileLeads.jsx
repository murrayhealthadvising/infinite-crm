import { useState, useMemo, useRef, useEffect } from 'react'
import { createPortal } from 'react-dom'
import { useNavigate } from 'react-router-dom'
import { useApp } from '../context/AppContext'
import { Search, Copy, Check, Ban, ShieldOff, StickyNote, PhoneCall, X, Zap, Loader2, Bell, ChevronRight } from 'lucide-react'
import { displayPhone, copyPhoneValue } from '../lib/phone'
import { haptic } from '../lib/haptics'
import VirtualList from '../lib/virtualList'
import RecentlyWorkedBar from '../components/RecentlyWorkedBar'
import PitchCountdown from '../components/PitchCountdown'
import ReminderSheet from '../components/ReminderSheet'

// Mobile lead database. Phone-only (desktop gets the full Leads page).
//
// Layout: the whole screen is a FIXED container pinned between the top of
// the viewport and the bottom nav. The search header sits outside the
// scroll area, so it stays locked at the top no matter how far you scroll.
// (Previously the page itself scrolled on iPhone because of body safe-area
// padding, which carried the search bar away with it.)
//
// Rows are a fixed 132px so the virtualizer never mis-measures (no jumps).
// Tap a row → bottom action sheet with Call, editable notes, opt-out,
// enroll, reminder, copy, and open-full.

const ROW_HEIGHT = 132
const WORKER_URL = (import.meta.env.VITE_CRM_WORKER_URL
  || 'https://infinite-crm-webhook.murrayhealthadvising.workers.dev').replace(/\/+$/, '')

function stageFor(lead, tags, getTag) {
  const id = lead?.stage || 'not-started'
  const t = (typeof getTag === 'function' ? getTag(id) : null) || tags.find(x => x.id === id) || tags[0] || null
  return { label: t?.label || id, color: t?.color || '#8899AA' }
}
const fullName = (l) => `${l?.first_name || ''} ${l?.last_name || ''}`.trim() || '—'

export default function MobileLeads() {
  const { leads, updateLead, user, tags, getTag } = useApp()
  const navigate = useNavigate()
  const [search, setSearch] = useState('')
  const [actionFor, setActionFor] = useState(null)
  const [enrollFor, setEnrollFor] = useState(null)
  const [remindFor, setRemindFor] = useState(null)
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
      return digits.length >= 3 && String(l.phone || '').replace(/\D/g, '').includes(digits)
    })
  }, [search, safeLeads])

  // Jump back to the top when the search changes so results are visible.
  useEffect(() => { if (scrollRef.current) scrollRef.current.scrollTop = 0 }, [search])

  return (
    <div className="flex flex-col"
      style={{
        position: 'fixed', left: 0, right: 0, top: 0,
        bottom: 'calc(56px + env(safe-area-inset-bottom, 0px))',
        paddingTop: 'env(safe-area-inset-top, 0px)',
        background: '#080B0F',
      }}>
      {/* LOCKED search header — outside the scroll area */}
      <div className="flex-shrink-0 px-3 pt-3 pb-2 border-b border-[#1A2130]" style={{ background: '#0D1117' }}>
        <div className="relative">
          <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-[#5A6A7A] pointer-events-none" />
          <input value={search} onChange={e => setSearch(e.target.value)}
            placeholder="Search name, phone, email…"
            enterKeyHint="search"
            className="w-full pl-10 pr-10 py-3 rounded-xl text-white bg-[#080B0F] border border-[#1A2130] focus:outline-none focus:border-[#00E5C340]"
            style={{ fontSize: 16 }} />
          {search && (
            <button onClick={() => setSearch('')}
              className="absolute right-2 top-1/2 -translate-y-1/2 p-2 rounded text-[#5A6A7A]">
              <X size={14} />
            </button>
          )}
        </div>
        <div className="flex items-center justify-between mt-1.5 px-1">
          <p className="text-[10px] text-[#5A6A7A] font-mono">{filtered.length} of {safeLeads.length} leads</p>
        </div>
        {!search && <div className="-mx-3 mt-1"><RecentlyWorkedBar /></div>}
      </div>

      {/* Scroll area */}
      <div ref={scrollRef} className="flex-1 overflow-y-auto overflow-x-hidden"
        style={{ overscrollBehavior: 'contain', WebkitOverflowScrolling: 'touch' }}>
        <VirtualList
          scrollRef={scrollRef}
          items={filtered}
          itemHeight={ROW_HEIGHT}
          overscan={10}
          spacerGap={0}
          renderItem={(lead) => (
            <MobileLeadRow key={lead.id} lead={lead} tags={safeTags} getTag={getTag}
              onTap={() => { haptic.tap(); setActionFor(lead.id) }} />
          )} />
        {filtered.length === 0 && (
          <div className="py-16 text-center text-[#5A6A7A] text-sm">
            {safeLeads.length === 0 ? 'No leads yet' : `No leads match "${search}"`}
          </div>
        )}
      </div>

      {actionFor && (
        <ActionSheet leadId={actionFor}
          onClose={() => setActionFor(null)}
          onOpen={() => { const id = actionFor; setActionFor(null); navigate(`/leads/${id}`) }}
          onEnroll={() => setEnrollFor(actionFor)}
          onRemind={() => setRemindFor(actionFor)}
          updateLead={updateLead}
          userId={user?.id} />
      )}
      {enrollFor && <EnrollSheet leadId={enrollFor} onClose={() => setEnrollFor(null)} />}
      {remindFor && <ReminderSheet presetLeadId={remindFor} onClose={() => setRemindFor(null)} />}
    </div>
  )
}

// ────────────────────────────────────────────────────────────────────────────
// Row — always 132px. Name + stage, source + countdown, phone/state, note.
// ────────────────────────────────────────────────────────────────────────────
function MobileLeadRow({ lead, tags, getTag, onTap }) {
  const name = fullName(lead)
  const initials = (name === '—' ? '?' : name.split(' ').map(s => s[0]).slice(0, 2).join('')).toUpperCase()
  const isOptedOut = lead.opted_out === true
  const { label: stageLabel, color: stageColor } = stageFor(lead, tags, getTag)
  const campaign = String(lead.campaign || lead.source || '').trim()
  const lastNote = (lead.notes || '').trim().split('\n').filter(l => l.trim()).pop() || ''

  return (
    <div className="px-3 border-b border-[#1A2130] active:bg-[#1A2130] flex items-center overflow-hidden"
      style={{ height: ROW_HEIGHT }} onClick={onTap}>
      <div className="flex items-start gap-3 w-full overflow-hidden">
        <div className="w-10 h-10 rounded-full flex items-center justify-center text-sm font-bold flex-shrink-0 mt-0.5"
          style={{ background: isOptedOut ? '#EF444420' : stageColor + '30', color: isOptedOut ? '#EF4444' : stageColor }}>
          {initials}
        </div>
        <div className="flex-1 min-w-0 overflow-hidden">
          <div className="flex items-center gap-2 min-w-0">
            <p className="text-[15px] font-semibold text-white truncate">{name}</p>
            <span className="text-[9px] font-mono uppercase tracking-wider px-1.5 py-0.5 rounded flex-shrink-0"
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
          <div className="flex items-center gap-2 mt-1 min-w-0 overflow-hidden">
            {campaign && (
              <span className="text-[10px] font-mono px-1.5 py-0.5 rounded truncate max-w-[150px] flex-shrink-0"
                style={{ background: '#1A2130', color: '#8AB4F8', border: '1px solid #2A3547' }}>
                {campaign}
              </span>
            )}
            <PitchCountdown leadId={lead.id} />
          </div>
          <div className="flex items-center gap-2 text-[12px] text-[#8899AA] font-mono mt-1 min-w-0">
            {lead.phone && <span className="truncate">{displayPhone(lead.phone)}</span>}
            {lead.state && <span className="flex-shrink-0">· {lead.state}{lead.zip ? ` ${lead.zip}` : ''}</span>}
          </div>
          <p className="text-[11px] truncate mt-0.5 flex items-center gap-1"
            style={{ color: lastNote ? '#C0D0E0' : '#3A4A5A' }}>
            <StickyNote size={9} className="flex-shrink-0" style={{ color: lastNote ? '#F59E0B' : '#3A4A5A' }} />
            <span className="truncate">{lastNote || 'No notes yet — tap to add'}</span>
          </p>
        </div>
        <ChevronRight size={16} className="text-[#2A3547] flex-shrink-0 self-center" />
      </div>
    </div>
  )
}

// ────────────────────────────────────────────────────────────────────────────
// Notes editor — types straight into lead.notes (the same notes box as the
// desktop card). Local state while typing so the cursor never jumps; saves
// 700ms after you stop typing and again when the sheet closes.
// ────────────────────────────────────────────────────────────────────────────
function NotesEditor({ lead, updateLead }) {
  const [text, setText] = useState(lead.notes || '')
  const [status, setStatus] = useState('idle')  // idle | typing | saving | saved
  const savedRef = useRef(lead.notes || '')
  const latestRef = useRef(lead.notes || '')
  const timer = useRef(null)

  const save = async () => {
    const v = latestRef.current
    if (v === savedRef.current) { setStatus(s => (s === 'typing' ? 'saved' : s)); return }
    setStatus('saving')
    try {
      await updateLead(lead.id, { notes: v })
      savedRef.current = v
      setStatus('saved')
    } catch { setStatus('idle') }
  }

  const onChange = (v) => {
    setText(v)
    latestRef.current = v
    setStatus('typing')
    clearTimeout(timer.current)
    timer.current = setTimeout(save, 700)
  }

  // Flush on close so nothing typed is ever lost.
  useEffect(() => () => {
    clearTimeout(timer.current)
    if (latestRef.current !== savedRef.current) {
      updateLead(lead.id, { notes: latestRef.current })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  return (
    <div className="rounded-xl border border-[#1A2130] overflow-hidden" style={{ background: '#080B0F' }}>
      <div className="flex items-center justify-between px-3 pt-2">
        <p className="text-[10px] font-mono uppercase tracking-wider text-[#F59E0B] flex items-center gap-1">
          <StickyNote size={10} /> Notes
        </p>
        <p className="text-[10px] font-mono text-[#5A6A7A]">
          {status === 'saving' ? 'Saving…' : status === 'saved' ? '✓ Saved' : status === 'typing' ? '…' : 'auto-saves'}
        </p>
      </div>
      <textarea value={text} onChange={e => onChange(e.target.value)}
        placeholder="Type notes for this lead…"
        rows={text ? Math.min(8, Math.max(3, text.split('\n').length + 1)) : 3}
        className="w-full px-3 pb-3 pt-1.5 bg-transparent text-white outline-none resize-none"
        style={{ fontSize: 16, lineHeight: 1.4 }} />
    </div>
  )
}

// ────────────────────────────────────────────────────────────────────────────
// Copy row — shows the actual value so you can see what you're copying.
// Tap anywhere on the row → copied to clipboard + buzz + "Copied" flash.
// ────────────────────────────────────────────────────────────────────────────
function CopyRow({ label, display, value }) {
  const [copied, setCopied] = useState(false)
  if (!display) return null
  const go = async () => {
    try {
      await navigator.clipboard.writeText(value || display)
      haptic.tap()
      setCopied(true)
      setTimeout(() => setCopied(false), 1300)
    } catch {}
  }
  return (
    <button onClick={go}
      className="w-full flex items-center gap-3 px-3 py-2.5 border-b border-[#1A2130] last:border-b-0 active:bg-[#1A2130] text-left">
      <span className="text-[10px] font-mono uppercase tracking-wider text-[#5A6A7A] w-12 flex-shrink-0">{label}</span>
      <span className="flex-1 min-w-0 text-sm text-white truncate">{display}</span>
      <span className="flex items-center gap-1 text-[11px] flex-shrink-0" style={{ color: copied ? '#00E5C3' : '#5A6A7A' }}>
        {copied ? <><Check size={13} /> Copied</> : <><Copy size={13} /> Copy</>}
      </span>
    </button>
  )
}

// ────────────────────────────────────────────────────────────────────────────
// Action sheet. Portaled to <body> so it sits above the bottom nav.
// ────────────────────────────────────────────────────────────────────────────
function ActionSheet({ leadId, onClose, onOpen, onEnroll, onRemind, updateLead, userId }) {
  const { leads, tags, getTag } = useApp()
  const lead = (Array.isArray(leads) ? leads : []).find(l => l.id === leadId)
  if (!lead) return null
  const safeTags = Array.isArray(tags) ? tags : []
  const name = fullName(lead)
  const isOptedOut = lead.opted_out === true
  const { label: stageLabel, color: stageColor } = stageFor(lead, safeTags, getTag)
  const campaign = String(lead.campaign || lead.source || '').trim()

  const toggleOptOut = async () => {
    const next = !isOptedOut
    if (!confirm(next
      ? `Opt ${name} out? No more auto-texts, and any running PitchPrfct workflow stops.`
      : `Resume contact with ${name}? (Won't auto re-enroll.)`)) return
    haptic.confirm()
    try { await updateLead(lead.id, { opted_out: next }) } catch {}
    if (next) {
      fetch(`${WORKER_URL}/pp-unenroll`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ agent_id: lead.user_id || lead.agent_id || userId, lead_id: lead.id, phone: lead.phone }),
      }).catch(() => {})
    }
  }

  return createPortal(
    <div className="fixed inset-0 z-50 flex items-end" onClick={onClose}>
      <div className="absolute inset-0 bg-black/60" />
      <div className="relative w-full rounded-t-2xl border-t border-[#1A2130] max-h-[92vh] flex flex-col"
        style={{ background: '#0E1318', paddingBottom: 'env(safe-area-inset-bottom, 0px)', transform: 'translateZ(0)' }}
        onClick={e => e.stopPropagation()}>
        <div className="flex justify-center pt-2 pb-1 flex-shrink-0">
          <div className="w-10 h-1 rounded-full" style={{ background: '#2A3547' }} />
        </div>

        {/* Header */}
        <div className="px-4 pb-3 flex items-start gap-3 flex-shrink-0">
          <div className="flex-1 min-w-0">
            <p className="text-lg font-bold text-white truncate">{name}</p>
            <div className="flex items-center gap-2 mt-1 flex-wrap">
              <span className="text-[10px] font-mono uppercase tracking-wider px-2 py-0.5 rounded"
                style={{ background: stageColor + '15', color: stageColor, border: `1px solid ${stageColor}40` }}>
                {stageLabel}
              </span>
              {campaign && (
                <span className="text-[10px] font-mono px-1.5 py-0.5 rounded"
                  style={{ background: '#1A2130', color: '#8AB4F8', border: '1px solid #2A3547' }}>
                  {campaign}
                </span>
              )}
              <PitchCountdown leadId={lead.id} />
              {isOptedOut && (
                <span className="inline-flex items-center gap-1 text-[10px] font-mono px-1.5 py-0.5 rounded"
                  style={{ background: '#EF444415', color: '#EF4444', border: '1px solid #EF444440' }}>
                  <ShieldOff size={9} /> Opted out
                </span>
              )}
            </div>
          </div>
          <button onClick={onClose} className="p-1 text-[#5A6A7A]"><X size={20} /></button>
        </div>

        <div className="flex-1 overflow-y-auto px-4 pb-5 space-y-3" style={{ overscrollBehavior: 'contain' }}>
          {lead.phone && (
            <a href={`tel:${lead.phone}`} onClick={() => haptic.tap()}
              className="w-full flex items-center justify-center gap-2 py-4 rounded-xl text-base font-bold text-black"
              style={{ background: 'linear-gradient(135deg, #00E5C3, #3B82F6)' }}>
              <PhoneCall size={18} /> Call {displayPhone(lead.phone)}
            </a>
          )}

          {/* Editable notes — writes to lead.notes, same as the desktop card */}
          <NotesEditor key={lead.id} lead={lead} updateLead={updateLead} />

          {/* Copy — see the value, tap to copy */}
          <div className="rounded-xl border border-[#1A2130] overflow-hidden" style={{ background: '#0D1117' }}>
            <CopyRow label="Name"  display={name !== '—' ? name : ''} />
            <CopyRow label="Phone" display={displayPhone(lead.phone)} value={copyPhoneValue(lead.phone) || lead.phone} />
            <CopyRow label="Email" display={lead.email || ''} />
          </div>

          <div className="grid grid-cols-2 gap-2">
            <button onClick={onRemind}
              className="flex items-center justify-center gap-2 py-3 rounded-xl text-sm font-semibold border border-[#1A2130] text-[#00E5C3]"
              style={{ background: '#0D1117' }}>
              <Bell size={14} /> Remind me
            </button>
            <button onClick={onEnroll}
              className="flex items-center justify-center gap-2 py-3 rounded-xl text-sm font-semibold border border-[#1A2130] text-[#A78BFA]"
              style={{ background: '#0D1117' }}>
              <Zap size={14} /> Enroll
            </button>
            <button onClick={toggleOptOut}
              className="flex items-center justify-center gap-2 py-3 rounded-xl text-sm font-semibold border"
              style={{
                background: isOptedOut ? '#EF444415' : '#0D1117',
                color:      isOptedOut ? '#EF4444'   : '#C0D0E0',
                borderColor: isOptedOut ? '#EF444440' : '#1A2130',
              }}>
              <Ban size={14} /> {isOptedOut ? 'Resume texts' : 'Opt out / stop texts'}
            </button>
            <button onClick={onOpen}
              className="flex items-center justify-center gap-2 py-3 rounded-xl text-sm font-semibold border border-[#1A2130] text-[#8899AA]"
              style={{ background: '#0D1117' }}>
              Full lead →
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body
  )
}

// ────────────────────────────────────────────────────────────────────────────
// Enroll sheet — pick a PitchPrfct workflow, fires /pp-enroll-manual.
// ────────────────────────────────────────────────────────────────────────────
function EnrollSheet({ leadId, onClose }) {
  const { leads } = useApp()
  const lead = (Array.isArray(leads) ? leads : []).find(l => l.id === leadId)
  const [workflows, setWorkflows] = useState(null)
  const [error, setError] = useState(null)
  const [busyId, setBusyId] = useState(null)
  const [success, setSuccess] = useState(null)
  const agentId = lead?.user_id || lead?.agent_id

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
        body: JSON.stringify({ agent_id: agentId, lead_id: leadId, workflow_id: wf.id, workflow_name: wf.name || '' }),
      })
      const j = await r.json().catch(() => ({}))
      if (!r.ok || !j.ok) { setError(j.error || `HTTP ${r.status}`); return }
      haptic.confirm()
      setSuccess(wf.name || 'workflow')
      setTimeout(onClose, 900)
    } catch (e) { setError(String(e)) }
    finally { setBusyId(null) }
  }

  return createPortal(
    <div className="fixed inset-0 z-[60] flex items-end" onClick={onClose}>
      <div className="absolute inset-0 bg-black/60" />
      <div className="relative w-full rounded-t-2xl border-t border-[#1A2130] max-h-[80vh] flex flex-col"
        style={{ background: '#0E1318', paddingBottom: 'env(safe-area-inset-bottom, 0px)' }}
        onClick={e => e.stopPropagation()}>
        <div className="flex items-center justify-between p-4 border-b border-[#1A2130]">
          <div className="min-w-0">
            <p className="text-[10px] font-mono uppercase tracking-wider text-[#A78BFA]">Enroll in workflow</p>
            <p className="text-sm font-semibold text-white truncate">{fullName(lead)}</p>
          </div>
          <button onClick={onClose} className="p-2 text-[#5A6A7A]"><X size={16} /></button>
        </div>
        <div className="flex-1 overflow-y-auto">
          {workflows === null && !error && (
            <p className="p-4 text-xs text-[#5A6A7A]"><Loader2 size={11} className="inline animate-spin mr-1" /> Loading workflows…</p>
          )}
          {error && <p className="p-4 text-xs text-[#EF4444]">{error}</p>}
          {success && (
            <div className="p-4 text-sm text-emerald-400 flex items-center gap-2"><Check size={14} /> Enrolled in "{success}"</div>
          )}
          {workflows && workflows.length === 0 && !error && (
            <p className="p-4 text-xs text-[#5A6A7A]">No workflows found. Add your PitchPrfct key in Settings.</p>
          )}
          {!success && workflows && workflows.map(wf => {
            const paused = wf.status && String(wf.status).toLowerCase() !== 'active'
            return (
              <button key={wf.id} onClick={() => enroll(wf)} disabled={!!busyId || paused}
                className="w-full flex items-center justify-between gap-3 px-4 py-3.5 border-b border-[#1A2130] text-left disabled:opacity-40 active:bg-[#1A2130]">
                <span className="text-sm text-white truncate">{wf.name || '(unnamed)'}</span>
                <span className="text-[11px] text-[#5A6A7A] flex-shrink-0 font-mono">
                  {busyId === wf.id ? 'enrolling…' : paused ? 'paused' : 'enroll →'}
                </span>
              </button>
            )
          })}
        </div>
      </div>
    </div>,
    document.body
  )
}
