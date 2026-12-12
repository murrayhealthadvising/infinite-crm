import { useState, useMemo, useEffect } from 'react'
import { useNavigate } from 'react-router-dom'
import { useApp } from '../context/AppContext'
import { Bell, Plus, Check, Clock, PhoneCall } from 'lucide-react'
import { format, isToday, isTomorrow, formatDistanceToNow } from 'date-fns'
import { displayPhone } from '../lib/phone'
import { haptic } from '../lib/haptics'
import ReminderSheet from '../components/ReminderSheet'
import { reminderType, isUntimed } from '../lib/reminderMeta'

// Phone Reminders tab. Overdue / Today / Upcoming, tap ✓ to finish, tap
// the lead to open it, "Tmrw" to push it a day. Anything set here also
// shows on the desktop Today calendar AND pops up on the laptop the next
// time you come back to it (ReminderNotifier).

const cleanNote = (n) => String(n || '').replace(/^\[(R[+-]?\d+|ACA-PAY|BDAY)\]\s*/, '').trim()
const KIND_LABEL = { call: 'Call', appt: 'Appt', task: 'Task' }

function dueLabel(d, untimed) {
  const t = untimed ? '' : ` ${format(d, 'h:mm a')}`
  if (isToday(d)) return `Today${t}`
  if (isTomorrow(d)) return `Tomorrow${t}`
  return format(d, 'EEE MMM d') + (untimed ? '' : ` · ${format(d, 'h:mm a')}`)
}

export default function MobileReminders() {
  const { reminders, refreshReminders, completeReminder, snoozeReminder, leads } = useApp()
  const navigate = useNavigate()
  const [adding, setAdding] = useState(false)
  const leadsById = useMemo(() => new Map((Array.isArray(leads) ? leads : []).map(l => [l.id, l])), [leads])

  useEffect(() => { refreshReminders?.() }, [])  // pick up anything set on another device

  const groups = useMemo(() => {
    const now = new Date()
    const open = (Array.isArray(reminders) ? reminders : [])
      .filter(r => !r.done_at && r.due_at)
      .map(r => ({ ...r, _d: new Date(r.due_at) }))
      .filter(r => !isNaN(r._d.getTime()))
      .sort((a, b) => a._d - b._d)
    return {
      overdue:  open.filter(r => r._d < now && !isToday(r._d)),
      today:    open.filter(r => isToday(r._d)),
      upcoming: open.filter(r => r._d > now && !isToday(r._d)).slice(0, 100),
    }
  }, [reminders])

  const total = groups.overdue.length + groups.today.length + groups.upcoming.length

  return (
    <div className="flex flex-col"
      style={{
        position: 'fixed', left: 0, right: 0, top: 0,
        bottom: 'calc(56px + env(safe-area-inset-bottom, 0px))',
        paddingTop: 'env(safe-area-inset-top, 0px)',
        background: '#080B0F',
      }}>
      <div className="flex-shrink-0 px-4 pt-4 pb-3 border-b border-[#1A2130] flex items-center justify-between" style={{ background: '#0D1117' }}>
        <div>
          <p className="text-lg font-bold text-white flex items-center gap-2"><Bell size={18} className="text-[#00E5C3]" /> Reminders</p>
          <p className="text-[11px] text-[#5A6A7A] font-mono">{total} open</p>
        </div>
        <button onClick={() => setAdding(true)}
          className="flex items-center gap-1.5 px-4 py-2.5 rounded-xl text-sm font-bold text-black"
          style={{ background: 'linear-gradient(135deg, #00E5C3, #3B82F6)' }}>
          <Plus size={15} /> New
        </button>
      </div>

      <div className="flex-1 overflow-y-auto" style={{ overscrollBehavior: 'contain' }}>
        {total === 0 && (
          <div className="py-20 text-center text-[#5A6A7A] text-sm px-8">
            Nothing due. Tap <span className="text-[#00E5C3]">New</span> or "Remind me" on any lead.
          </div>
        )}
        <Group title="Overdue" color="#EF4444" items={groups.overdue} leadsById={leadsById}
          onDone={completeReminder} onSnooze={snoozeReminder} onOpenLead={(id) => navigate(`/leads/${id}`)} />
        <Group title="Today" color="#00E5C3" items={groups.today} leadsById={leadsById}
          onDone={completeReminder} onSnooze={snoozeReminder} onOpenLead={(id) => navigate(`/leads/${id}`)} />
        <Group title="Upcoming" color="#8AB4F8" items={groups.upcoming} leadsById={leadsById}
          onDone={completeReminder} onSnooze={snoozeReminder} onOpenLead={(id) => navigate(`/leads/${id}`)} />
        <div className="h-6" />
      </div>

      {adding && <ReminderSheet onClose={() => setAdding(false)} />}
    </div>
  )
}

function Group({ title, color, items, leadsById, onDone, onSnooze, onOpenLead }) {
  if (!items.length) return null
  return (
    <div>
      <p className="px-4 pt-4 pb-1.5 text-[10px] font-mono uppercase tracking-wider" style={{ color }}>
        {title} · {items.length}
      </p>
      {items.map(r => (
        <ReminderRow key={r.id} r={r} lead={r.lead_id ? leadsById.get(r.lead_id) : null}
          overdue={title === 'Overdue'} onDone={onDone} onSnooze={onSnooze} onOpenLead={onOpenLead} />
      ))}
    </div>
  )
}

function ReminderRow({ r, lead, overdue, onDone, onSnooze, onOpenLead }) {
  const [leaving, setLeaving] = useState(false)
  const name = lead ? (`${lead.first_name || ''} ${lead.last_name || ''}`.trim() || displayPhone(lead.phone)) : 'General reminder'
  const note = cleanNote(r.note)

  const done = () => {
    haptic.confirm()
    setLeaving(true)
    setTimeout(() => onDone(r.id), 180)
  }
  const tomorrow = () => {
    const d = new Date(r._d)
    const base = d < new Date() ? new Date() : d
    base.setDate(base.getDate() + 1)
    if (d < new Date()) base.setHours(9, 0, 0, 0)
    haptic.tap()
    onSnooze(r.id, base.toISOString())
  }

  return (
    <div className="mx-3 mb-2 rounded-xl border p-3 flex items-start gap-3 transition-opacity"
      style={{ background: '#0D1117', borderColor: overdue ? '#EF444430' : '#1A2130', opacity: leaving ? 0.3 : 1 }}>
      <button onClick={done} aria-label="Mark done"
        className="w-7 h-7 rounded-full border-2 flex items-center justify-center flex-shrink-0 mt-0.5 active:bg-[#00E5C320]"
        style={{ borderColor: overdue ? '#EF4444' : '#2A3547' }}>
        {leaving && <Check size={14} className="text-[#00E5C3]" />}
      </button>
      <div className="flex-1 min-w-0" onClick={() => lead && onOpenLead(lead.id)}>
        <div className="flex items-center gap-2">
          <span className="text-[9px] font-mono uppercase px-1.5 py-0.5 rounded" style={{ background: '#1A2130', color: '#8899AA' }}>
            {reminderType(r)}
          </span>
          <p className="text-[15px] font-semibold text-white truncate">{name}</p>
        </div>
        {note && <p className="text-[13px] text-[#C0D0E0] mt-1 line-clamp-2">{note}</p>}
        <p className="text-[11px] font-mono mt-1 flex items-center gap-1" style={{ color: overdue ? '#EF4444' : '#8899AA' }}>
          <Clock size={10} /> {overdue ? `${formatDistanceToNow(r._d)} overdue` : dueLabel(r._d, isUntimed(r))}
        </p>
      </div>
      <div className="flex flex-col gap-1.5 flex-shrink-0">
        {lead?.phone && (
          <a href={`tel:${lead.phone}`} onClick={() => haptic.tap()}
            className="w-9 h-9 rounded-lg flex items-center justify-center text-black"
            style={{ background: 'linear-gradient(135deg, #00E5C3, #3B82F6)' }}>
            <PhoneCall size={15} />
          </a>
        )}
        <button onClick={tomorrow}
          className="h-7 px-2 rounded-lg text-[10px] font-semibold border border-[#1A2130] text-[#8899AA]">
          Tmrw
        </button>
      </div>
    </div>
  )
}
