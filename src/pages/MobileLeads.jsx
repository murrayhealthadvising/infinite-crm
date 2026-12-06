import { useState, useMemo, useRef, useEffect } from 'react'
import { useNavigate } from 'react-router-dom'
import { useApp } from '../context/AppContext'
import { Search, Phone, Mail, Copy, Check, Ban, ShieldOff, StickyNote, PhoneCall, X, Plus } from 'lucide-react'
import { displayPhone, copyPhoneValue } from '../lib/phone'
import { haptic } from '../lib/haptics'
import VirtualList from '../lib/virtualList'
import RecentlyWorkedBar from '../components/RecentlyWorkedBar'

// Mobile-first "zoomed out" lead browser. No stage filters, no bulk actions,
// no delete-all, no columns — it's the agent's database on their phone.
// Every row gives one-tap access to the four things an agent does on
// mobile: Call, Opt out, Copy (name/phone/email), and jot a quick note.
//
// Not shown here because they're desktop-only: Today, Warm Bucket, Pipeline
// kanban, campaign/TZ/tag filter pills, side-tag editor, import/export.
// Agents who need those features open the CRM on a laptop.
//
// Replaces the full Leads page below the `lg` breakpoint via the router in
// App.jsx — not accessed directly.

export default function MobileLeads() {
  const { leads, updateLead, user } = useApp()
  const navigate = useNavigate()
  const [search, setSearch] = useState('')
  const [expandedId, setExpandedId] = useState(null)  // row showing action buttons
  const [quickNoteFor, setQuickNoteFor] = useState(null)  // lead id → quick-note modal
  const scrollRef = useRef(null)

  const safeLeads = Array.isArray(leads) ? leads : []

  // Phone-aware search — matches names/emails/cities AND phone digits.
  const filtered = useMemo(() => {
    const q = search.toLowerCase().trim()
    if (!q) return safeLeads
    const digits = search.replace(/\D/g, '')
    return safeLeads.filter(l => {
      const hay = `${l.first_name || ''} ${l.last_name || ''} ${l.email || ''} ${l.city || ''} ${l.state || ''} ${l.campaign || ''}`.toLowerCase()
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
      {/* Sticky top: search bar + count */}
      <div className="flex-shrink-0 px-3 pt-3 pb-2 border-b border-[#1A2130]" style={{ background: '#0D1117' }}>
        <div className="relative">
          <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-[#5A6A7A] pointer-events-none" />
          <input value={search} onChange={e => setSearch(e.target.value)}
            placeholder="Search name, phone, email…"
            className="w-full pl-10 pr-10 py-3 rounded-xl text-base text-white bg-[#080B0F] border border-[#1A2130] focus:outline-none focus:border-[#00E5C340]"
            style={{ fontSize: 16 }}  /* 16px prevents iOS zoom-on-focus */ />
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

      {/* Recently-worked strip (same component as desktop) */}
      <div className="flex-shrink-0 pt-2" style={{ background: '#080B0F' }}>
        <RecentlyWorkedBar />
      </div>

      {/* Scrollable lead list — virtualized so 2000+ leads don't choke on
          a phone's weaker CPU. */}
      <div ref={scrollRef} className="flex-1 overflow-y-auto overflow-x-hidden">
        <VirtualList
          scrollRef={scrollRef}
          items={filtered}
          itemHeight={expandedId ? 180 : 108}
          overscan={8}
          spacerGap={0}
          renderItem={(lead) => (
            <MobileLeadRow key={lead.id} lead={lead}
              expanded={expandedId === lead.id}
              onToggle={() => setExpandedId(x => x === lead.id ? null : lead.id)}
              onOpen={() => navigate(`/leads/${lead.id}`)}
              onQuickNote={() => setQuickNoteFor(lead.id)}
              updateLead={updateLead}
              userId={user?.id} />
          )} />
        {filtered.length === 0 && (
          <div className="py-16 text-center text-[#5A6A7A] text-sm">
            {safeLeads.length === 0 ? 'No leads yet' : `No leads match "${search}"`}
          </div>
        )}
      </div>

      {/* Quick-note bottom sheet */}
      {quickNoteFor && (
        <QuickNoteSheet leadId={quickNoteFor}
          onClose={() => setQuickNoteFor(null)} />
      )}
    </div>
  )
}

// ────────────────────────────────────────────────────────────────────────────
// Single lead row. Two states:
//   collapsed — avatar + name + phone + email + tap-to-expand
//   expanded  — adds Call / Opt Out / Note / Copy row at the bottom
// Tap the row body to expand; tap the "open" arrow to go to full detail.
// ────────────────────────────────────────────────────────────────────────────
function MobileLeadRow({ lead, expanded, onToggle, onOpen, onQuickNote, updateLead, userId }) {
  const name = `${lead.first_name || ''} ${lead.last_name || ''}`.trim() || '—'
  const initials = (name === '—' ? '?' : name.split(' ').map(s => s[0]).slice(0, 2).join('')).toUpperCase()
  const phoneStr = displayPhone(lead.phone)
  const isOptedOut = lead.opted_out === true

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
      // Fire the worker /pp-unenroll so any active workflow stops NOW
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
    <div
      className="px-3 py-2 border-b border-[#1A2130] active:bg-[#1A2130] transition-colors"
      onClick={onToggle}
    >
      <div className="flex items-center gap-3">
        {/* Avatar */}
        <div className="w-10 h-10 rounded-full flex items-center justify-center text-sm font-bold flex-shrink-0"
          style={{
            background: isOptedOut ? '#EF444420' : '#00E5C320',
            color:      isOptedOut ? '#EF4444'   : '#00E5C3',
          }}>
          {initials}
        </div>

        {/* Name + meta */}
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2">
            <p className="text-[15px] font-semibold text-white truncate">{name}</p>
            {isOptedOut && (
              <span className="inline-flex items-center gap-0.5 text-[9px] font-mono px-1 py-0.5 rounded flex-shrink-0"
                style={{ background: '#EF444415', color: '#EF4444', border: '1px solid #EF444440' }}>
                <ShieldOff size={8} /> Out
              </span>
            )}
          </div>
          <div className="flex items-center gap-3 text-[12px] text-[#8899AA] font-mono mt-0.5 min-w-0">
            {phoneStr && <span className="truncate">{phoneStr}</span>}
            {lead.state && <span className="flex-shrink-0">{lead.state}{lead.zip ? ` ${lead.zip}` : ''}</span>}
          </div>
          {lead.email && (
            <p className="text-[11px] text-[#5A6A7A] truncate mt-0.5">{lead.email}</p>
          )}
        </div>
      </div>

      {/* Expanded action row — Call / Opt out / Note / Copy menu */}
      {expanded && (
        <div className="mt-3 flex items-center gap-2" onClick={e => e.stopPropagation()}>
          {/* Call — the main hero button */}
          {lead.phone && (
            <a href={`tel:${lead.phone}`}
              onClick={() => haptic.tap()}
              className="flex-1 flex items-center justify-center gap-2 py-3 rounded-xl text-sm font-bold text-black"
              style={{ background: 'linear-gradient(135deg, #00E5C3, #3B82F6)' }}>
              <PhoneCall size={16} /> Call
            </a>
          )}
          {/* Opt out toggle */}
          <button onClick={toggleOptOut}
            className="flex items-center justify-center gap-1.5 px-3 py-3 rounded-xl text-xs font-semibold border"
            style={{
              background: isOptedOut ? '#EF444415' : '#1A2130',
              color:      isOptedOut ? '#EF4444'   : '#8899AA',
              borderColor: isOptedOut ? '#EF444440' : '#1A2130',
            }}>
            <Ban size={14} />
          </button>
          {/* Quick note */}
          <button onClick={() => onQuickNote()}
            className="flex items-center justify-center gap-1.5 px-3 py-3 rounded-xl text-xs font-semibold border border-[#1A2130] text-[#F59E0B]">
            <StickyNote size={14} />
          </button>
          {/* Open full detail */}
          <button onClick={onOpen}
            className="flex items-center justify-center gap-1.5 px-3 py-3 rounded-xl text-xs font-semibold border border-[#1A2130] text-[#8899AA]">
            →
          </button>
        </div>
      )}

      {/* Copy pills — only shown while expanded. Taps copy, buzzes, flashes
          check mark. Keeps the common "I need this on my clipboard right
          now" action one tap away. */}
      {expanded && (
        <div className="mt-2 flex items-center gap-2 flex-wrap" onClick={e => e.stopPropagation()}>
          {name !== '—' && (
            <CopyPill label="Name" value={name} field="name" active={copiedField === 'name'}
              onCopy={() => copy('name', name)} />
          )}
          {lead.phone && (
            <CopyPill label="Phone" value={displayPhone(lead.phone)} field="phone" active={copiedField === 'phone'}
              onCopy={() => copy('phone', copyPhoneValue(lead.phone) || lead.phone)} />
          )}
          {lead.email && (
            <CopyPill label="Email" value={lead.email} field="email" active={copiedField === 'email'}
              onCopy={() => copy('email', lead.email)} />
          )}
        </div>
      )}
    </div>
  )
}

function CopyPill({ label, field, active, onCopy }) {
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
// Quick-note bottom sheet — one textarea, a Save button, done. Writes to
// the lead's `notes` field, appending to whatever's already there.
// ────────────────────────────────────────────────────────────────────────────
function QuickNoteSheet({ leadId, onClose }) {
  const { leads, updateLead } = useApp()
  const lead = (Array.isArray(leads) ? leads : []).find(l => l.id === leadId)
  const [note, setNote] = useState('')
  const [saving, setSaving] = useState(false)
  const inputRef = useRef(null)

  useEffect(() => { setTimeout(() => inputRef.current?.focus(), 50) }, [])

  const save = async () => {
    const v = note.trim()
    if (!v || !lead || saving) return
    setSaving(true)
    const stamp = new Date().toLocaleString()
    const existing = (lead.notes || '').trim()
    const next = existing ? `${existing}\n\n[${stamp}]\n${v}` : `[${stamp}]\n${v}`
    try {
      await updateLead(leadId, { notes: next })
      haptic.tap()
      onClose()
    } catch (e) {
      console.error('[quick-note] save failed', e)
    } finally { setSaving(false) }
  }

  const name = lead ? `${lead.first_name || ''} ${lead.last_name || ''}`.trim() : ''

  return (
    <div className="fixed inset-0 z-50 flex items-end" onClick={onClose}>
      <div className="absolute inset-0 bg-black/60" />
      <div
        className="relative w-full rounded-t-2xl border-t border-[#1A2130] p-4 pb-6"
        style={{
          background: '#0E1318',
          paddingBottom: 'calc(1.5rem + env(safe-area-inset-bottom, 0px))',
        }}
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
          rows={4} placeholder="What happened? (vm, texted back, said call later, etc.)"
          className="w-full px-3 py-2.5 rounded-xl text-sm text-white border border-[#1A2130] bg-[#080B0F] outline-none focus:border-[#00E5C340]"
          style={{ fontSize: 16 }} />
        <div className="mt-3 flex gap-2">
          <button onClick={onClose}
            className="px-4 py-2.5 rounded-xl text-sm text-[#8899AA] border border-[#1A2130]">
            Cancel
          </button>
          <button onClick={save} disabled={!note.trim() || saving}
            className="flex-1 flex items-center justify-center gap-2 py-2.5 rounded-xl text-sm font-bold text-black disabled:opacity-40"
            style={{ background: 'linear-gradient(135deg, #00E5C3, #3B82F6)' }}>
            <Plus size={14} /> {saving ? 'Saving…' : 'Add note'}
          </button>
        </div>
      </div>
    </div>
  )
}
