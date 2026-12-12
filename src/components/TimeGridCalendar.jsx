import { useState, useMemo, useRef, useEffect, useLayoutEffect } from 'react'
import { format, addDays, startOfDay, isSameDay, isPast, differenceInMinutes } from 'date-fns'
import { Check, X } from 'lucide-react'

// Google-Calendar-style time grid (Day / 5 days / Week). Used by the Today page.
//
// • Full 24 hours, hour lines, labels in the left gutter like Google.
// • Events placed by time and sized by duration. Overlapping events sit
//   side-by-side in columns (Google's layout) instead of stacking on top of
//   each other. Clusters wider than MAX_COLS collapse into a "+N more" chip
//   that opens a list.
// • All-day strip under the day headers (Google all-day events).
// • Red "now" line across today's column.
// • Click an empty spot → new reminder at that time (snapped to 15 min).
// • Drag a reminder → move it to any day AND time (snapped to 15 min).
// • Click a day header → jump to that day in Day view.

export const HOUR_PX = 48
const DAY_PX = HOUR_PX * 24
const SNAP_MIN = 15
const MAX_COLS = 4
const MIN_BLOCK_MIN = 30   // short reminders still get a readable block

export const KIND_COLORS = {
  call: '#34D399',   // green
  appt: '#60A5FA',   // blue
  task: '#FBBF24',   // amber
}
const GCAL_COLOR = '#8AB4F8'

const cleanNote = (n) => String(n || '').replace(/^\[(R[+-]?\d+|ACA-PAY|BDAY)\]\s*/, '').trim()
const KIND_LABEL = { call: 'Call', appt: 'Appt', task: 'Task' }

function shortTime(d) {
  return format(d, d.getMinutes() === 0 ? 'ha' : 'h:mma').toLowerCase()
}
function minsOfDay(d) { return d.getHours() * 60 + d.getMinutes() }

// Google-style overlap layout. Returns items with {col, cols}.
function layoutDay(items) {
  const sorted = [...items].sort((a, b) => a.startMin - b.startMin || (b.endMin - b.startMin) - (a.endMin - a.startMin))
  const out = []
  let cluster = [], clusterEnd = -1, colEnds = []
  const flush = () => {
    const cols = colEnds.length
    const clusterStart = cluster.length ? Math.min(...cluster.map(c => c.startMin)) : 0
    for (const it of cluster) out.push({ ...it, cols, clusterStart })
    cluster = []; colEnds = []; clusterEnd = -1
  }
  for (const it of sorted) {
    if (cluster.length && it.startMin >= clusterEnd) flush()
    let col = colEnds.findIndex(end => end <= it.startMin)
    if (col === -1) { col = colEnds.length; colEnds.push(it.layoutEnd) } else colEnds[col] = it.layoutEnd
    cluster.push({ ...it, col })
    clusterEnd = Math.max(clusterEnd, it.layoutEnd)
  }
  if (cluster.length) flush()
  return out
}

export default function TimeGridCalendar({
  days, reminders, gcalEvents = [], leadById,
  onSlotClick, onReminderClick, onDropAt, onCompleteReminder, onDeleteReminder, onDayClick,
}) {
  const scrollRef = useRef(null)
  const [nowTs, setNowTs] = useState(Date.now())
  useEffect(() => { const t = setInterval(() => setNowTs(Date.now()), 60 * 1000); return () => clearInterval(t) }, [])
  const now = new Date(nowTs)
  const [dragOverKey, setDragOverKey] = useState(null)
  const [overflow, setOverflow] = useState(null)   // { key, items, top, colIndex }

  // Scroll to "now − 2h" when today is visible, otherwise 7 AM — like Google.
  const rangeKey = days.map(d => d.toDateString()).join('|')
  useLayoutEffect(() => {
    const el = scrollRef.current
    if (!el) return
    const hasToday = days.some(d => isSameDay(d, new Date()))
    const targetMin = hasToday ? Math.max(0, minsOfDay(new Date()) - 120) : 7 * 60
    el.scrollTop = (targetMin / 60) * HOUR_PX
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rangeKey])

  // Build per-day event lists (reminders + Google events) with layout info.
  const { timedByDay, allDayByDay } = useMemo(() => {
    const timed = new Map(days.map(d => [d.toDateString(), []]))
    const allDay = new Map(days.map(d => [d.toDateString(), []]))
    for (const r of reminders) {
      if (!r.due_at) continue
      const start = new Date(r.due_at)
      if (isNaN(start)) continue
      const key = startOfDay(start).toDateString()
      if (!timed.has(key)) continue
      const durMin = r.end_at
        ? Math.max(15, differenceInMinutes(new Date(r.end_at), start))
        : (r.kind === 'appt' ? 30 : 15)
      const startMin = minsOfDay(start)
      const endMin = Math.min(24 * 60, startMin + durMin)
      timed.get(key).push({
        type: 'rem', id: r.id, r, start, startMin, endMin,
        layoutEnd: Math.max(endMin, startMin + MIN_BLOCK_MIN),
      })
    }
    for (const e of gcalEvents) {
      const start = new Date(e.startAt)
      if (isNaN(start)) continue
      const key = startOfDay(start).toDateString()
      if (e.allDay) { if (allDay.has(key)) allDay.get(key).push(e); continue }
      if (!timed.has(key)) continue
      const end = e.endAt ? new Date(e.endAt) : new Date(start.getTime() + 30 * 60000)
      const startMin = minsOfDay(start)
      const endMin = isSameDay(start, end) ? Math.max(startMin + 15, minsOfDay(end)) : 24 * 60
      timed.get(key).push({
        type: 'gcal', id: 'g-' + e.id, e, start, startMin, endMin,
        layoutEnd: Math.max(endMin, startMin + MIN_BLOCK_MIN),
      })
    }
    const laid = new Map()
    for (const [k, list] of timed) laid.set(k, layoutDay(list))
    return { timedByDay: laid, allDayByDay: allDay }
  }, [reminders, gcalEvents, rangeKey])

  const hasAllDay = days.some(d => (allDayByDay.get(d.toDateString()) || []).length > 0)
  const gridCols = `56px repeat(${days.length}, minmax(0, 1fr))`

  const yToMinutes = (clientY, colEl) => {
    const rect = colEl.getBoundingClientRect()
    const y = clientY - rect.top
    const m = Math.round(((y / HOUR_PX) * 60) / SNAP_MIN) * SNAP_MIN
    return Math.max(0, Math.min(24 * 60 - SNAP_MIN, m))
  }
  const atMinutes = (day, m) => { const d = new Date(day); d.setHours(0, m, 0, 0); return d }

  return (
    <div className="flex-1 flex flex-col overflow-hidden" style={{ background: '#0B0F14' }}>
      {/* Day headers */}
      <div className="grid flex-shrink-0 border-b border-[#1A2130]" style={{ gridTemplateColumns: gridCols, paddingRight: 8 }}>
        <div className="text-[10px] text-[#5A6A7A] font-mono flex items-end justify-center pb-1">
          {Intl.DateTimeFormat().resolvedOptions().timeZone?.split('/')[1]?.slice(0, 3)?.toUpperCase() || ''}
        </div>
        {days.map(d => {
          const isNow = isSameDay(d, now)
          return (
            <button key={d.toDateString()} onClick={() => onDayClick?.(d)}
              className="py-2 flex flex-col items-center gap-1 hover:bg-[#ffffff05]" title="Open this day">
              <span className="text-[11px] font-medium tracking-wide" style={{ color: isNow ? '#8AB4F8' : '#8899AA' }}>
                {format(d, 'EEE').toUpperCase()}
              </span>
              <span className="w-10 h-10 rounded-full flex items-center justify-center text-[22px] leading-none"
                style={isNow ? { background: '#8AB4F8', color: '#0B0F14', fontWeight: 600 } : { color: '#E3E8EE' }}>
                {format(d, 'd')}
              </span>
            </button>
          )
        })}
      </div>

      {/* All-day strip */}
      {hasAllDay && (
        <div className="grid flex-shrink-0 border-b border-[#1A2130]" style={{ gridTemplateColumns: gridCols, paddingRight: 8 }}>
          <div />
          {days.map(d => (
            <div key={d.toDateString()} className="px-0.5 py-1 space-y-0.5 border-l border-[#1A2130] min-w-0">
              {(allDayByDay.get(d.toDateString()) || []).slice(0, 3).map(e => (
                <a key={e.id} href={e.htmlLink || '#'} target="_blank" rel="noopener noreferrer"
                  className="block truncate text-[11px] font-medium px-1.5 py-0.5 rounded"
                  style={{ background: GCAL_COLOR, color: '#0B0F14' }} title={e.summary}>
                  {e.summary}
                </a>
              ))}
            </div>
          ))}
        </div>
      )}

      {/* Scrollable 24h grid */}
      <div ref={scrollRef} className="flex-1 overflow-y-auto" style={{ scrollbarGutter: 'stable' }}
        onClick={() => setOverflow(null)}>
        <div className="grid relative" style={{ gridTemplateColumns: gridCols, height: DAY_PX }}>
          {/* Hour gutter */}
          <div className="relative">
            {Array.from({ length: 24 }).map((_, h) => h === 0 ? null : (
              <div key={h} className="absolute right-2 text-[10px] text-[#7A8794] -translate-y-1/2"
                style={{ top: h * HOUR_PX }}>
                {format(new Date(2000, 0, 1, h), 'h a')}
              </div>
            ))}
          </div>

          {days.map(day => {
            const key = day.toDateString()
            const items = timedByDay.get(key) || []
            const isNow = isSameDay(day, now)
            const visible = []
            const hidden = new Map()   // clusterStart → hidden items
            for (const it of items) {
              if (it.cols > MAX_COLS && it.col >= MAX_COLS - 1) {
                if (!hidden.has(it.clusterStart)) hidden.set(it.clusterStart, [])
                hidden.get(it.clusterStart).push(it)
              } else visible.push(it)
            }
            return (
              <div key={key} className="relative border-l border-[#1A2130]"
                style={{ background: dragOverKey === key ? '#8AB4F80D' : 'transparent' }}
                onClick={(e) => {
                  if (e.target !== e.currentTarget) return
                  onSlotClick?.(atMinutes(day, yToMinutes(e.clientY, e.currentTarget)))
                }}
                onDragOver={(e) => { e.preventDefault(); if (dragOverKey !== key) setDragOverKey(key) }}
                onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setDragOverKey(null) }}
                onDrop={(e) => {
                  e.preventDefault()
                  setDragOverKey(null)
                  const id = e.dataTransfer.getData('text/reminder-id')
                  if (!id) return
                  const grabOffset = parseFloat(e.dataTransfer.getData('text/grab-offset') || '0') || 0
                  const m = yToMinutes(e.clientY - grabOffset, e.currentTarget)
                  onDropAt?.(id, atMinutes(day, m))
                }}>
                {/* hour + half-hour lines */}
                {Array.from({ length: 24 }).map((_, h) => (
                  <div key={h} className="absolute left-0 right-0 pointer-events-none" style={{ top: h * HOUR_PX, height: HOUR_PX }}>
                    <div className="border-t border-[#1A2130]" />
                  </div>
                ))}

                {visible.map(it => {
                  const cols = Math.min(it.cols, MAX_COLS)
                  const widthPct = 100 / cols
                  const top = (it.startMin / 60) * HOUR_PX
                  const height = Math.max(20, ((it.endMin - it.startMin) / 60) * HOUR_PX - 2)
                  const style = {
                    top, height,
                    left: `calc(${it.col * widthPct}% + 1px)`,
                    width: `calc(${widthPct}% - 3px)`,
                  }
                  if (it.type === 'gcal') {
                    const e = it.e
                    return (
                      <a key={it.id} href={e.htmlLink || '#'} target="_blank" rel="noopener noreferrer"
                        onClick={(ev) => ev.stopPropagation()}
                        className="absolute rounded-md px-1.5 overflow-hidden hover:brightness-110 z-[1]"
                        style={{ ...style, background: GCAL_COLOR, color: '#0B0F14', boxShadow: '0 0 0 1px #0B0F14' }}
                        title={`${e.summary} · ${shortTime(it.start)}${e.location ? ' · ' + e.location : ''}`}>
                        <EventText title={e.summary} time={shortTime(it.start)} height={height} />
                      </a>
                    )
                  }
                  const r = it.r
                  const lead = r.lead_id ? leadById.get(r.lead_id) : null
                  const name = lead ? ([lead.first_name, lead.last_name].filter(Boolean).join(' ') || lead.phone) : ''
                  const note = cleanNote(r.note)
                  const title = name ? `${KIND_LABEL[r.kind] || 'Reminder'}: ${name}` : (note || KIND_LABEL[r.kind] || 'Reminder')
                  const done = !!r.done_at
                  const overdue = !done && isPast(it.start)
                  const color = KIND_COLORS[r.kind] || KIND_COLORS.call
                  return (
                    <div key={it.id}
                      draggable={!done}
                      onDragStart={(e) => {
                        e.stopPropagation()
                        e.dataTransfer.setData('text/reminder-id', r.id)
                        const rect = e.currentTarget.getBoundingClientRect()
                        e.dataTransfer.setData('text/grab-offset', String(e.clientY - rect.top))
                        e.dataTransfer.effectAllowed = 'move'
                      }}
                      onClick={(e) => { e.stopPropagation(); onReminderClick?.(r) }}
                      className="absolute rounded-md px-1.5 overflow-hidden group cursor-pointer hover:brightness-110 z-[1]"
                      style={{
                        ...style,
                        background: done ? '#1A2130' : color,
                        color: done ? '#7A8794' : '#0B0F14',
                        boxShadow: overdue ? '0 0 0 1px #0B0F14, inset 3px 0 0 #EF4444' : '0 0 0 1px #0B0F14',
                        textDecoration: done ? 'line-through' : 'none',
                      }}
                      title={`${title} · ${shortTime(it.start)}${note && name ? ' — ' + note : ''}`}>
                      <EventText title={title} time={shortTime(it.start)} sub={name ? note : ''} height={height} />
                      {!done && (
                        <div className="absolute top-0.5 right-0.5 hidden group-hover:flex gap-0.5" onClick={e => e.stopPropagation()}>
                          <button onClick={() => onCompleteReminder?.(r.id)} title="Done"
                            className="w-4 h-4 rounded bg-black/30 hover:bg-black/50 flex items-center justify-center">
                            <Check size={10} />
                          </button>
                          <button onClick={() => { if (confirm('Delete this reminder?')) onDeleteReminder?.(r.id) }} title="Delete"
                            className="w-4 h-4 rounded bg-black/30 hover:bg-black/50 flex items-center justify-center">
                            <X size={10} />
                          </button>
                        </div>
                      )}
                    </div>
                  )
                })}

                {/* "+N more" chips for very crowded time slots */}
                {[...hidden.entries()].map(([startMin, list]) => {
                  const widthPct = 100 / MAX_COLS
                  return (
                    <button key={'more-' + startMin}
                      onClick={(e) => { e.stopPropagation(); setOverflow({ key, startMin, list }) }}
                      className="absolute rounded-md text-[11px] font-semibold z-[2] hover:brightness-125"
                      style={{
                        top: (startMin / 60) * HOUR_PX, height: 22,
                        left: `calc(${(MAX_COLS - 1) * widthPct}% + 1px)`, width: `calc(${widthPct}% - 3px)`,
                        background: '#2A3547', color: '#E3E8EE',
                      }}>
                      +{list.length}
                    </button>
                  )
                })}

                {/* Overflow list popover */}
                {overflow && overflow.key === key && (
                  <div className="absolute z-30 left-1 right-1 rounded-lg border border-[#2A3547] shadow-2xl p-1.5 max-h-72 overflow-y-auto"
                    style={{ top: (overflow.startMin / 60) * HOUR_PX + 24, background: '#151B23' }}
                    onClick={e => e.stopPropagation()}>
                    {overflow.list.map(it => {
                      if (it.type === 'gcal') {
                        return (
                          <a key={it.id} href={it.e.htmlLink || '#'} target="_blank" rel="noopener noreferrer"
                            className="block px-2 py-1.5 rounded hover:bg-[#1A2130] text-xs text-white truncate">
                            <span className="text-[#8AB4F8] mr-1">{shortTime(it.start)}</span>{it.e.summary}
                          </a>
                        )
                      }
                      const lead = it.r.lead_id ? leadById.get(it.r.lead_id) : null
                      const name = lead ? ([lead.first_name, lead.last_name].filter(Boolean).join(' ') || lead.phone) : cleanNote(it.r.note)
                      return (
                        <button key={it.id} onClick={() => { setOverflow(null); onReminderClick?.(it.r) }}
                          className="w-full text-left px-2 py-1.5 rounded hover:bg-[#1A2130] text-xs text-white truncate flex items-center gap-1.5">
                          <span className="w-2 h-2 rounded-full flex-shrink-0" style={{ background: KIND_COLORS[it.r.kind] || KIND_COLORS.call }} />
                          <span className="text-[#8899AA]">{shortTime(it.start)}</span>
                          <span className="truncate">{name}</span>
                        </button>
                      )
                    })}
                  </div>
                )}

                {/* Now line */}
                {isNow && (
                  <div className="absolute left-0 right-0 pointer-events-none z-[3]" style={{ top: (minsOfDay(now) / 60) * HOUR_PX }}>
                    <div className="absolute -left-1.5 -top-1.5 w-3 h-3 rounded-full" style={{ background: '#EA4335' }} />
                    <div style={{ height: 2, background: '#EA4335' }} />
                  </div>
                )}
              </div>
            )
          })}
        </div>
      </div>
    </div>
  )
}

// Google-style block text: one line "Title, 9am" when short; title + time
// (+ optional sub-line) when tall enough.
function EventText({ title, time, sub, height }) {
  if (height < 34) {
    return (
      <p className="text-[11px] leading-[18px] truncate">
        <span className="font-semibold">{title}</span><span className="opacity-80">, {time}</span>
      </p>
    )
  }
  return (
    <div className="pt-0.5 leading-tight">
      <p className="text-[11px] font-semibold truncate">{title}</p>
      <p className="text-[11px] opacity-80 truncate">{time}</p>
      {sub && height >= 52 && <p className="text-[10px] opacity-75 truncate">{sub}</p>}
    </div>
  )
}
