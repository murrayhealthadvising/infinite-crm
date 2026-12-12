import { useState, useEffect, useMemo, useCallback } from 'react'
import { createPortal } from 'react-dom'
import { useNavigate, useLocation } from 'react-router-dom'
import { Bell, X, Check, Clock, ExternalLink } from 'lucide-react'
import { formatDistanceToNow, format, isToday } from 'date-fns'
import { useApp } from '../context/AppContext'
import { reminderType } from '../lib/reminderMeta'

// Desktop reminder pop-up. When you come back to the laptop — page load,
// switching back to the tab, waking the computer — it re-pulls reminders
// (so anything you set from your phone is included) and pops a panel in
// the top-right with everything that's come due.
//
// Per reminder: Open lead / Done / Snooze 1h / Dismiss. "Dismiss all"
// clears the panel. Dismissals are remembered per reminder+due-time, so a
// dismissed reminder stays quiet — but if it's snoozed (new due time) it
// will pop again when the new time hits.
//
// Desktop only (≥1024px). Phones have the Reminders tab instead.

const MAX_SHOWN = 6
const cleanNote = (n) => String(n || '').replace(/^\[(R[+-]?\d+|ACA-PAY|BDAY)\]\s*/, '').trim()
const ackKey = (uid) => `reminder-ack:${uid || 'anon'}`

function readAcks(uid) {
  try { return JSON.parse(localStorage.getItem(ackKey(uid)) || '{}') || {} } catch { return {} }
}
function writeAcks(uid, acks) {
  try { localStorage.setItem(ackKey(uid), JSON.stringify(acks)) } catch {}
}

export default function ReminderNotifier() {
  const { reminders, refreshReminders, completeReminder, snoozeReminder, leads, user } = useApp()
  const navigate = useNavigate()
  const location = useLocation()
  // The Today page already lists overdue reminders in its side rail — the
  // pop-up there just covers the calendar. Stay quiet on /today.
  const onToday = location.pathname.startsWith('/today')
  const uid = user?.id
  const [isDesktop, setIsDesktop] = useState(() => typeof window !== 'undefined' && window.innerWidth >= 1024)
  const [acks, setAcks] = useState(() => readAcks(uid))
  const [tick, setTick] = useState(0)        // re-evaluate "due" every minute
  const [hidden, setHidden] = useState(false) // collapse without acking

  useEffect(() => { setAcks(readAcks(uid)) }, [uid])

  useEffect(() => {
    const onResize = () => setIsDesktop(window.innerWidth >= 1024)
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])

  // Re-pull from Supabase whenever the agent comes back to the laptop.
  const wake = useCallback(() => {
    if (document.hidden) return
    try { refreshReminders?.() } catch {}
    setHidden(false)
    setTick(t => t + 1)
  }, [refreshReminders])

  useEffect(() => {
    if (!isDesktop) return
    wake()
    window.addEventListener('focus', wake)
    document.addEventListener('visibilitychange', wake)
    const minute = setInterval(() => setTick(t => t + 1), 60 * 1000)
    const fiveMin = setInterval(() => { if (!document.hidden) refreshReminders?.() }, 5 * 60 * 1000)
    return () => {
      window.removeEventListener('focus', wake)
      document.removeEventListener('visibilitychange', wake)
      clearInterval(minute); clearInterval(fiveMin)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isDesktop])

  const leadsById = useMemo(() => new Map((Array.isArray(leads) ? leads : []).map(l => [l.id, l])), [leads])

  const due = useMemo(() => {
    const now = Date.now()
    return (Array.isArray(reminders) ? reminders : [])
      .filter(r => !r.done_at && r.due_at)
      .filter(r => { const t = new Date(r.due_at).getTime(); return isFinite(t) && t <= now })
      .filter(r => acks[r.id] !== r.due_at)
      .sort((a, b) => new Date(b.due_at) - new Date(a.due_at))  // newest-due first
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reminders, acks, tick])

  const ack = (r) => {
    const next = { ...acks, [r.id]: r.due_at }
    setAcks(next); writeAcks(uid, next)
  }
  const ackAll = () => {
    const next = { ...acks }
    for (const r of due) next[r.id] = r.due_at
    setAcks(next); writeAcks(uid, next)
  }

  if (!isDesktop || onToday || due.length === 0) return null

  if (hidden) {
    return createPortal(
      <button onClick={() => setHidden(false)}
        className="fixed top-4 right-4 z-40 flex items-center gap-2 px-3 py-2 rounded-full shadow-2xl border border-[#00E5C340] text-sm font-semibold text-[#00E5C3]"
        style={{ background: '#0E1318' }}>
        <Bell size={14} /> {due.length} due
      </button>,
      document.body
    )
  }

  const shown = due.slice(0, MAX_SHOWN)
  const more = due.length - shown.length

  return createPortal(
    <div className="fixed top-4 right-4 z-40 w-[380px] rounded-2xl border border-[#1A2130] shadow-2xl overflow-hidden"
      style={{ background: '#0E1318' }}>
      <div className="flex items-center justify-between px-4 py-3 border-b border-[#1A2130]" style={{ background: '#00E5C30D' }}>
        <p className="text-sm font-bold text-white flex items-center gap-2">
          <Bell size={15} className="text-[#00E5C3]" />
          {due.length} reminder{due.length === 1 ? '' : 's'} due
        </p>
        <div className="flex items-center gap-1">
          <button onClick={ackAll} className="text-[11px] text-[#8899AA] hover:text-white px-2 py-1 rounded hover:bg-[#1A2130]">
            Dismiss all
          </button>
          <button onClick={() => setHidden(true)} className="p-1 rounded text-[#5A6A7A] hover:text-white hover:bg-[#1A2130]" title="Minimize">
            <X size={14} />
          </button>
        </div>
      </div>

      <div className="max-h-[60vh] overflow-y-auto divide-y divide-[#1A2130]">
        {shown.map(r => {
          const lead = r.lead_id ? leadsById.get(r.lead_id) : null
          const name = lead ? (`${lead.first_name || ''} ${lead.last_name || ''}`.trim() || lead.phone || 'Lead') : 'General reminder'
          const d = new Date(r.due_at)
          const note = cleanNote(r.note)
          return (
            <div key={r.id} className="px-4 py-3">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-white truncate">
                    <span className="text-[10px] font-mono uppercase text-[#2DD4BF] mr-1.5">{reminderType(r)}</span>{name}
                  </p>
                  {note && <p className="text-xs text-[#C0D0E0] mt-0.5 line-clamp-2">{note}</p>}
                  <p className="text-[10px] font-mono text-[#F59E0B] mt-1 flex items-center gap-1">
                    <Clock size={9} /> {isToday(d) ? format(d, 'h:mm a') : format(d, 'MMM d, h:mm a')} · {formatDistanceToNow(d, { addSuffix: true })}
                  </p>
                </div>
                <button onClick={() => ack(r)} className="p-1 text-[#3A4A5A] hover:text-white flex-shrink-0" title="Dismiss">
                  <X size={12} />
                </button>
              </div>
              <div className="flex items-center gap-1.5 mt-2">
                {lead && (
                  <button onClick={() => { ack(r); navigate(`/leads/${lead.id}`) }}
                    className="flex items-center gap-1 px-2.5 py-1 rounded-md text-[11px] font-semibold text-black"
                    style={{ background: 'linear-gradient(135deg, #00E5C3, #3B82F6)' }}>
                    <ExternalLink size={10} /> Open lead
                  </button>
                )}
                <button onClick={() => completeReminder(r.id)}
                  className="flex items-center gap-1 px-2.5 py-1 rounded-md text-[11px] border border-[#10B98140] text-[#10B981] hover:bg-[#10B98115]">
                  <Check size={10} /> Done
                </button>
                <button onClick={() => snoozeReminder(r.id, new Date(Date.now() + 60 * 60 * 1000).toISOString())}
                  className="flex items-center gap-1 px-2.5 py-1 rounded-md text-[11px] border border-[#1A2130] text-[#8899AA] hover:text-white">
                  <Clock size={10} /> 1 hr
                </button>
              </div>
            </div>
          )
        })}
      </div>

      {more > 0 && (
        <button onClick={() => { navigate('/today'); setHidden(true) }}
          className="w-full px-4 py-2.5 text-xs text-[#00E5C3] border-t border-[#1A2130] hover:bg-[#1A2130]">
          + {more} more — open Today →
        </button>
      )}
    </div>,
    document.body
  )
}
