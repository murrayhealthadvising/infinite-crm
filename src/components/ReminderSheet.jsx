import { useState, useMemo, useEffect, useRef } from 'react'
import { createPortal } from 'react-dom'
import { X, Search, Bell, Check, Loader2 } from 'lucide-react'
import { useApp } from '../context/AppContext'
import { displayPhone } from '../lib/phone'
import { haptic } from '../lib/haptics'
import { dayAnchor } from '../lib/reminderMeta'

// Mobile bottom sheet for creating a reminder. Two entry points:
//   • From a lead's action sheet — lead is pre-picked (presetLeadId)
//   • From the Reminders tab "+ New" — agent searches for the lead first
// Quick-pick chips cover 90% of cases so it's 2 taps on a call: pick a
// time chip, hit Save. Saved reminders sync everywhere (Today calendar on
// desktop, the laptop pop-up notifier, Google Calendar if connected).

function toLocalInput(d) {
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`
}
function at(daysFromNow, hour, minute = 0) {
  const d = new Date()
  d.setDate(d.getDate() + daysFromNow)
  d.setHours(hour, minute, 0, 0)
  return d
}
function quickChips() {
  const now = new Date()
  const inHour = new Date(now.getTime() + 60 * 60 * 1000)
  inHour.setSeconds(0, 0)
  const tonight = at(0, 18)
  const chips = [{ label: 'In 1 hr', date: inHour }]
  if (tonight > now) chips.push({ label: 'Tonight 6pm', date: tonight })
  chips.push(
    { label: 'Tomorrow 9am', date: at(1, 9) },
    { label: 'Tomorrow 1pm', date: at(1, 13) },
    { label: 'In 3 days',    date: at(3, 9) },
    { label: 'Next week',    date: at(7, 9) },
  )
  return chips
}

export default function ReminderSheet({ presetLeadId = null, onClose }) {
  const { leads, addReminder } = useApp()
  const safeLeads = Array.isArray(leads) ? leads : []
  const [leadId, setLeadId] = useState(presetLeadId)
  const [q, setQ] = useState('')
  const [kind, setKind] = useState('call')
  // Day-only by default; "Add a time" switches to exact times.
  const [timed, setTimed] = useState(false)
  const [when, setWhen] = useState(() => toLocalInput(dayAnchor(at(1, 9))))
  const [chipLabel, setChipLabel] = useState('Tomorrow')
  const [note, setNote] = useState('')
  const [saving, setSaving] = useState(false)
  const [done, setDone] = useState(false)
  const searchRef = useRef(null)
  const timeChips = useMemo(quickChips, [])
  const dayChips = useMemo(() => [
    { label: 'Today',     date: dayAnchor(new Date()) },
    { label: 'Tomorrow',  date: dayAnchor(at(1, 10)) },
    { label: 'In 3 days', date: dayAnchor(at(3, 10)) },
    { label: 'Next week', date: dayAnchor(at(7, 10)) },
  ], [])
  const chips = timed ? timeChips : dayChips

  useEffect(() => { if (!presetLeadId) setTimeout(() => searchRef.current?.focus(), 80) }, [presetLeadId])

  const lead = safeLeads.find(l => l.id === leadId)
  const leadName = lead ? (`${lead.first_name || ''} ${lead.last_name || ''}`.trim() || displayPhone(lead.phone) || 'Lead') : ''

  const results = useMemo(() => {
    const t = q.trim().toLowerCase()
    if (!t) return []
    const digits = q.replace(/\D/g, '')
    return safeLeads.filter(l => {
      const hay = `${l.first_name || ''} ${l.last_name || ''} ${l.email || ''}`.toLowerCase()
      if (hay.includes(t)) return true
      return digits.length >= 3 && String(l.phone || '').replace(/\D/g, '').includes(digits)
    }).slice(0, 8)
  }, [q, safeLeads])

  const save = async () => {
    if (!when || saving) return
    setSaving(true)
    try {
      const due = timed ? new Date(when) : dayAnchor(new Date(when))
      const row = await addReminder({ lead_id: leadId || null, kind, due_at: due.toISOString(), all_day: !timed, note: note.trim() || null })
      if (row) {
        haptic.confirm()
        setDone(true)
        setTimeout(onClose, 600)
      }
    } finally { setSaving(false) }
  }

  return createPortal(
    <div className="fixed inset-0 z-[60] flex items-end" onClick={onClose}>
      <div className="absolute inset-0 bg-black/60" />
      <div className="relative w-full rounded-t-2xl border-t border-[#1A2130] max-h-[90vh] flex flex-col"
        style={{ background: '#0E1318', paddingBottom: 'env(safe-area-inset-bottom, 0px)' }}
        onClick={e => e.stopPropagation()}>
        <div className="flex justify-center pt-2 pb-1"><div className="w-10 h-1 rounded-full" style={{ background: '#2A3547' }} /></div>
        <div className="flex items-center justify-between px-4 pb-3">
          <p className="text-base font-bold text-white flex items-center gap-2"><Bell size={16} className="text-[#00E5C3]" /> New reminder</p>
          <button onClick={onClose} className="p-1 text-[#5A6A7A]"><X size={18} /></button>
        </div>

        <div className="flex-1 overflow-y-auto px-4 pb-4 space-y-4">
          {/* Lead picker */}
          <div>
            <p className="text-[10px] font-mono uppercase tracking-wider text-[#5A6A7A] mb-1.5">Lead</p>
            {lead ? (
              <div className="flex items-center justify-between px-3 py-2.5 rounded-xl border border-[#00E5C340]" style={{ background: '#00E5C310' }}>
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-white truncate">{leadName}</p>
                  {lead.phone && <p className="text-[11px] text-[#8899AA] font-mono">{displayPhone(lead.phone)}</p>}
                </div>
                {!presetLeadId && (
                  <button onClick={() => { setLeadId(null); setQ('') }} className="text-[11px] text-[#8899AA] px-2">Change</button>
                )}
              </div>
            ) : (
              <>
                <div className="relative">
                  <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-[#5A6A7A]" />
                  <input ref={searchRef} value={q} onChange={e => setQ(e.target.value)}
                    placeholder="Search lead (or leave blank for a general reminder)"
                    className="w-full pl-9 pr-3 py-2.5 rounded-xl text-white bg-[#080B0F] border border-[#1A2130] outline-none focus:border-[#00E5C340]"
                    style={{ fontSize: 16 }} />
                </div>
                {results.length > 0 && (
                  <div className="mt-1.5 rounded-xl border border-[#1A2130] overflow-hidden">
                    {results.map(l => (
                      <button key={l.id} onClick={() => { setLeadId(l.id); setQ('') }}
                        className="w-full text-left px-3 py-2.5 border-b border-[#1A2130] last:border-b-0 active:bg-[#1A2130]">
                        <p className="text-sm text-white truncate">{`${l.first_name || ''} ${l.last_name || ''}`.trim() || '—'}</p>
                        <p className="text-[11px] text-[#5A6A7A] font-mono">{displayPhone(l.phone)}</p>
                      </button>
                    ))}
                  </div>
                )}
              </>
            )}
          </div>

          {/* Type */}
          <div className="flex gap-2">
            {[['call', 'Call'], ['task', 'Task'], ['appt', 'Appt']].map(([k, label]) => (
              <button key={k} onClick={() => setKind(k)}
                className="flex-1 py-2 rounded-xl text-sm font-semibold border"
                style={kind === k
                  ? { background: '#00E5C315', color: '#00E5C3', borderColor: '#00E5C340' }
                  : { background: '#0D1117', color: '#8899AA', borderColor: '#1A2130' }}>
                {label}
              </button>
            ))}
          </div>

          {/* When — quick chips + exact picker */}
          <div>
            <div className="flex items-center justify-between mb-1.5">
              <p className="text-[10px] font-mono uppercase tracking-wider text-[#5A6A7A]">When</p>
              <button onClick={() => {
                  const next = !timed
                  setTimed(next); setChipLabel('')
                  if (next) { const d = new Date(when); d.setHours(9, 0, 0, 0); setWhen(toLocalInput(d)) }
                }}
                className="text-[11px] px-2.5 py-1 rounded-full border"
                style={timed ? { color: '#2DD4BF', borderColor: '#2DD4BF60', background: '#2DD4BF12' } : { color: '#8899AA', borderColor: '#1A2130' }}>
                {timed ? '🕐 Has a time · remove' : '🕐 Add a time'}
              </button>
            </div>
            <div className="flex flex-wrap gap-2 mb-2">
              {chips.map(c => (
                <button key={c.label} onClick={() => { setWhen(toLocalInput(c.date)); setChipLabel(c.label) }}
                  className="px-3 py-2 rounded-full text-xs font-semibold border"
                  style={chipLabel === c.label
                    ? { background: '#3B82F620', color: '#8AB4F8', borderColor: '#3B82F660' }
                    : { background: '#0D1117', color: '#8899AA', borderColor: '#1A2130' }}>
                  {c.label}
                </button>
              ))}
            </div>
            <input type={timed ? 'datetime-local' : 'date'} value={timed ? when : when.slice(0, 10)}
              onChange={e => { setWhen(timed ? e.target.value : `${e.target.value}T10:00`); setChipLabel('') }}
              className="w-full px-3 py-2.5 rounded-xl text-white bg-[#080B0F] border border-[#1A2130] outline-none focus:border-[#00E5C340]"
              style={{ fontSize: 16, colorScheme: 'dark' }} />
          </div>

          {/* Note */}
          <div>
            <p className="text-[10px] font-mono uppercase tracking-wider text-[#5A6A7A] mb-1.5">Note (optional)</p>
            <textarea value={note} onChange={e => setNote(e.target.value)} rows={2}
              placeholder="e.g. call back after work, spouse will be home"
              className="w-full px-3 py-2.5 rounded-xl text-white bg-[#080B0F] border border-[#1A2130] outline-none focus:border-[#00E5C340]"
              style={{ fontSize: 16 }} />
          </div>

          <button onClick={save} disabled={saving || done || !when}
            className="w-full flex items-center justify-center gap-2 py-3.5 rounded-xl text-base font-bold text-black disabled:opacity-60"
            style={{ background: 'linear-gradient(135deg, #00E5C3, #3B82F6)' }}>
            {done ? <><Check size={16} /> Saved</> : saving ? <><Loader2 size={16} className="animate-spin" /> Saving…</> : <><Bell size={16} /> Save reminder</>}
          </button>
        </div>
      </div>
    </div>,
    document.body
  )
}
