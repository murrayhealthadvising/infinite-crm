import { useState, useMemo, useRef, useEffect, useLayoutEffect } from 'react'
import { format, startOfDay, isSameDay, isPast, differenceInMinutes } from 'date-fns'
import { Check, X, Clock } from 'lucide-react'
import { isUntimed, reminderTitle, reminderType, cleanReminderNote } from '../lib/reminderMeta'

// Google-Calendar-style time grid (Day / 5 days / Week) for the Today page.
//
// TOP — task strip per day (like Google Tasks): every reminder WITHOUT a
//   specific time — policy-effective dates, 30-day check-ins, birthdays,
//   ACA payments, plain "call Sarah" reminders. Greyed, with a circle to
//   click off. Google all-day events sit above them in blue.
// GRID — only things with a real time: your Google / Calendly appointments
//   (solid blue, like Google) and any reminder you deliberately gave a time
//   (dark card with a teal bar + check circle, so it never looks like an
//   appointment).
//
// Drag a task from the strip onto the grid → it gets that time.
// Drag a timed reminder back up onto a day's strip → it goes back to day-only.
// Overlapping grid items sit side by side; >4 at once collapse to "+N".

export const HOUR_PX = 48
const DAY_PX = HOUR_PX * 24
const SNAP_MIN = 15
const MAX_COLS = 4
const MIN_BLOCK_MIN = 30
const STRIP_ROWS = 4          // task cards shown per day before "+N more"
const GCAL_COLOR = '#8AB4F8'
const TASK_BAR = '#2DD4BF'

function shortTime(d) { return format(d, d.getMinutes() === 0 ? 'ha' : 'h:mma').toLowerCase() }
function minsOfDay(d) { return d.getHours() * 60 + d.getMinutes() }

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
  onSlotClick, onReminderClick, onDropAt, onDropDay, onCompleteReminder, onUncompleteReminder, onDeleteReminder, onDayClick,
}) {
  const scrollRef = useRef(null)
  const [nowTs, setNowTs] = useState(Date.now())
  useEffect(() => { const t = setInterval(() => setNowTs(Date.now()), 60 * 1000); return () => clearInterval(t) }, [])
  const now = new Date(nowTs)
  const [dragOverKey, setDragOverKey] = useState(null)
  const [stripOverKey, setStripOverKey] = useState(null)
  const [overflow, setOverflow] = useState(null)
  const [stripExpanded, setStripExpanded] = useState(false)

  const rangeKey = days.map(d => d.toDateString()).join('|')
  useLayoutEffect(() => {
    const el = scrollRef.current
    if (!el) return
    const hasToday = days.some(d => isSameDay(d, new Date()))
    const targetMin = hasToday ? Math.max(0, minsOfDay(new Date()) - 120) : 7 * 60
    el.scrollTop = (targetMin / 60) * HOUR_PX
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rangeKey])

  const { timedByDay, tasksByDay, allDayByDay } = useMemo(() => {
    const timed = new Map(days.map(d => [d.toDateString(), []]))
    const tasks = new Map(days.map(d => [d.toDateString(), []]))
    const allDay = new Map(days.map(d => [d.toDateString(), []]))
    for (const r of reminders) {
      if (!r.due_at) continue
      const start = new Date(r.due_at)
      if (isNaN(start)) continue
      const key = startOfDay(start).toDateString()
      if (!timed.has(key)) continue
      if (isUntimed(r)) { tasks.get(key).push(r); continue }
      const durMin = r.end_at ? Math.max(15, differenceInMinutes(new Date(r.end_at), start)) : 15
      const startMin = minsOfDay(start)
      const endMin = Math.min(24 * 60, startMin + durMin)
      timed.get(key).push({ type: 'rem', id: r.id, r, start, startMin, endMin, layoutEnd: Math.max(endMin, startMin + MIN_BLOCK_MIN) })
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
      timed.get(key).push({ type: 'gcal', id: 'g-' + e.id, e, start, startMin, endMin, layoutEnd: Math.max(endMin, startMin + MIN_BLOCK_MIN) })
    }
    // Open tasks first, then done (faded) at the bottom.
    for (const [k, list] of tasks) list.sort((a, b) => (!!a.done_at - !!b.done_at))
    const laid = new Map()
    for (const [k, list] of timed) laid.set(k, layoutDay(list))
    return { timedByDay: laid, tasksByDay: tasks, allDayByDay: allDay }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reminders, gcalEvents, rangeKey])

  const maxTasks = Math.max(0, ...days.map(d => (tasksByDay.get(d.toDateString()) || []).length + (allDayByDay.get(d.toDateString()) || []).length))
  const showStrip = true   // always shown so you can drag a timed reminder back up to "no time"
  const gridCols = `56px repeat(${days.length}, minmax(0, 1fr))`

  const yToMinutes = (clientY, colEl) => {
    const rect = colEl.getBoundingClientRect()
    const m = Math.round((((clientY - rect.top) / HOUR_PX) * 60) / SNAP_MIN) * SNAP_MIN
    return Math.max(0, Math.min(24 * 60 - SNAP_MIN, m))
  }
  const atMinutes = (day, m) => { const d = new Date(day); d.setHours(0, m, 0, 0); return d }
  const nameOf = (r) => { const l = r.lead_id ? leadById.get(r.lead_id) : null; return l || null }

  return (
    <div className="flex-1 flex flex-col overflow-hidden" style={{ background: '#0B0F14' }}>
      {/* Day headers */}
      <div className="grid flex-shrink-0" style={{ gridTemplateColumns: gridCols, paddingRight: 8 }}>
        <div />
        {days.map(d => {
          const isNow = isSameDay(d, now)
          return (
            <button key={d.toDateString()} onClick={() => onDayClick?.(d)}
              className="pt-2 pb-1 flex flex-col items-center gap-1 hover:bg-[#ffffff05]" title="Open this day">
              <span className="text-[11px] font-medium tracking-wide" style={{ color: isNow ? GCAL_COLOR : '#8899AA' }}>
                {format(d, 'EEE').toUpperCase()}
              </span>
              <span className="w-10 h-10 rounded-full flex items-center justify-center text-[22px] leading-none"
                style={isNow ? { background: GCAL_COLOR, color: '#0B0F14', fontWeight: 600 } : { color: '#E3E8EE' }}>
                {format(d, 'd')}
              </span>
              {(() => {
                const open = (tasksByDay.get(d.toDateString()) || []).filter(r => !r.done_at).length
                return open > 0 ? (
                  <span className="text-[10px] font-bold px-1.5 rounded-full" style={{ background: '#2DD4BF', color: '#0B0F14' }}>
                    {open} task{open === 1 ? '' : 's'}
                  </span>
                ) : <span className="h-[15px]" />
              })()}
            </button>
          )
        })}
      </div>

      {/* Task strip — all-day Google events + day-only reminders */}
      {showStrip && (
        <div className="grid flex-shrink-0 border-b border-[#1A2130] overflow-y-auto"
          style={{ gridTemplateColumns: gridCols, paddingRight: 8, maxHeight: stripExpanded ? '45vh' : 'none' }}>
          <div className="text-[10px] font-bold uppercase tracking-wider text-[#C9D1D9] text-right pr-2 pt-2 leading-tight">
            Tasks
            {maxTasks > STRIP_ROWS && (
              <button onClick={() => setStripExpanded(v => !v)} className="block ml-auto mt-1 text-[#8AB4F8] normal-case tracking-normal text-[10px]">
                {stripExpanded ? 'less' : 'all'}
              </button>
            )}
          </div>
          {days.map(d => {
            const key = d.toDateString()
            const gAll = allDayByDay.get(key) || []
            const tasks = tasksByDay.get(key) || []
            const limit = stripExpanded ? Infinity : Math.max(0, STRIP_ROWS - gAll.length)
            const shown = tasks.slice(0, limit)
            const extra = tasks.length - shown.length
            return (
              <div key={key}
                className="px-1 py-1.5 space-y-1 border-l border-[#1A2130] min-w-0 min-h-[40px]"
                style={{ background: stripOverKey === key ? '#2DD4BF14' : 'transparent' }}
                onDragOver={(e) => { e.preventDefault(); if (stripOverKey !== key) setStripOverKey(key) }}
                onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setStripOverKey(null) }}
                onDrop={(e) => {
                  e.preventDefault(); setStripOverKey(null)
                  const id = e.dataTransfer.getData('text/reminder-id')
                  if (id) onDropDay?.(id, d)
                }}>
                {gAll.map(e => (
                  <a key={e.id} href={e.htmlLink || '#'} target="_blank" rel="noopener noreferrer"
                    className="block truncate text-[11px] font-medium px-1.5 py-0.5 rounded"
                    style={{ background: GCAL_COLOR, color: '#0B0F14' }} title={e.summary}>
                    {e.summary}
                  </a>
                ))}
                {shown.map(r => (
                  <TaskChip key={r.id} r={r} lead={nameOf(r)}
                    onOpen={() => onReminderClick?.(r)}
                    onToggle={() => (r.done_at ? onUncompleteReminder?.(r.id) : onCompleteReminder?.(r.id))} />
                ))}
                {extra > 0 && (
                  <button onClick={() => setStripExpanded(true)}
                    className="w-full text-left text-[12px] font-semibold text-[#C9D1D9] hover:text-white px-2 py-1 rounded-md border border-dashed border-[#2A3547] hover:bg-[#1A2130]">
                    +{extra} more
                  </button>
                )}
              </div>
            )
          })}
        </div>
      )}

      {/* 24h grid */}
      <div ref={scrollRef} className="flex-1 overflow-y-auto" style={{ scrollbarGutter: 'stable' }}
        onClick={() => setOverflow(null)}>
        <div className="grid relative" style={{ gridTemplateColumns: gridCols, height: DAY_PX }}>
          <div className="relative">
            {Array.from({ length: 24 }).map((_, h) => h === 0 ? null : (
              <div key={h} className="absolute right-2 text-[10px] text-[#7A8794] -translate-y-1/2" style={{ top: h * HOUR_PX }}>
                {format(new Date(2000, 0, 1, h), 'h a')}
              </div>
            ))}
          </div>

          {days.map(day => {
            const key = day.toDateString()
            const items = timedByDay.get(key) || []
            const isNow = isSameDay(day, now)
            const visible = [], hidden = new Map()
            for (const it of items) {
              if (it.cols > MAX_COLS && it.col >= MAX_COLS - 1) {
                if (!hidden.has(it.clusterStart)) hidden.set(it.clusterStart, [])
                hidden.get(it.clusterStart).push(it)
              } else visible.push(it)
            }
            return (
              <div key={key} className="relative border-l border-[#1A2130]"
                style={{ background: dragOverKey === key ? '#8AB4F80D' : 'transparent' }}
                onClick={(e) => { if (e.target === e.currentTarget) onSlotClick?.(atMinutes(day, yToMinutes(e.clientY, e.currentTarget))) }}
                onDragOver={(e) => { e.preventDefault(); if (dragOverKey !== key) setDragOverKey(key) }}
                onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setDragOverKey(null) }}
                onDrop={(e) => {
                  e.preventDefault(); setDragOverKey(null)
                  const id = e.dataTransfer.getData('text/reminder-id')
                  if (!id) return
                  const grab = parseFloat(e.dataTransfer.getData('text/grab-offset') || '0') || 0
                  onDropAt?.(id, atMinutes(day, yToMinutes(e.clientY - grab, e.currentTarget)))
                }}>
                {Array.from({ length: 24 }).map((_, h) => (
                  <div key={h} className="absolute left-0 right-0 pointer-events-none border-t border-[#1A2130]" style={{ top: h * HOUR_PX }} />
                ))}

                {visible.map(it => {
                  const cols = Math.min(it.cols, MAX_COLS)
                  const w = 100 / cols
                  const top = (it.startMin / 60) * HOUR_PX
                  const height = Math.max(22, ((it.endMin - it.startMin) / 60) * HOUR_PX - 2)
                  const pos = { top, height, left: `calc(${it.col * w}% + 1px)`, width: `calc(${w}% - 3px)` }
                  if (it.type === 'gcal') {
                    const e = it.e
                    return (
                      <a key={it.id} href={e.htmlLink || '#'} target="_blank" rel="noopener noreferrer"
                        onClick={(ev) => ev.stopPropagation()}
                        className="absolute rounded-md px-1.5 overflow-hidden hover:brightness-110 z-[1]"
                        style={{ ...pos, background: GCAL_COLOR, color: '#0B0F14', boxShadow: '0 0 0 1px #0B0F14' }}
                        title={`${e.summary} · ${shortTime(it.start)}${e.location ? ' · ' + e.location : ''}`}>
                        <EventText title={e.summary} time={shortTime(it.start)} height={height} />
                      </a>
                    )
                  }
                  // A reminder you gave a time — looks like a task, NOT an appointment.
                  const r = it.r
                  const done = !!r.done_at
                  const overdue = !done && isPast(it.start)
                  const title = reminderTitle(r, nameOf(r))
                  return (
                    <div key={it.id} draggable={!done}
                      onDragStart={(e) => {
                        e.stopPropagation()
                        e.dataTransfer.setData('text/reminder-id', r.id)
                        e.dataTransfer.setData('text/grab-offset', String(e.clientY - e.currentTarget.getBoundingClientRect().top))
                        e.dataTransfer.effectAllowed = 'move'
                      }}
                      onClick={(e) => { e.stopPropagation(); onReminderClick?.(r) }}
                      className="absolute rounded-md overflow-hidden group cursor-pointer z-[1] flex items-start gap-1 pl-1 pr-1"
                      style={{
                        ...pos,
                        background: '#1C2530',
                        borderLeft: `3px solid ${overdue ? '#F87171' : TASK_BAR}`,
                        boxShadow: '0 0 0 1px #0B0F14',
                        opacity: done ? 0.45 : 1,
                      }}
                      title={`${title} · ${shortTime(it.start)}`}>
                      <button onClick={(e) => { e.stopPropagation(); done ? onUncompleteReminder?.(r.id) : onCompleteReminder?.(r.id) }}
                        className="mt-[3px] w-3.5 h-3.5 rounded-full border flex items-center justify-center flex-shrink-0"
                        style={{ borderColor: done ? TASK_BAR : '#7A8794', background: done ? TASK_BAR : 'transparent' }}
                        title={done ? 'Mark not done' : 'Mark done'}>
                        {done && <Check size={9} className="text-[#0B0F14]" />}
                      </button>
                      <div className="min-w-0 flex-1 text-[#E3E8EE]" style={{ textDecoration: done ? 'line-through' : 'none' }}>
                        <EventText title={title} time={shortTime(it.start)} height={height} />
                      </div>
                      {!done && (
                        <button onClick={(e) => { e.stopPropagation(); if (confirm('Delete this reminder?')) onDeleteReminder?.(r.id) }}
                          className="hidden group-hover:flex mt-0.5 w-4 h-4 rounded hover:bg-black/40 items-center justify-center text-[#8899AA] flex-shrink-0" title="Delete">
                          <X size={10} />
                        </button>
                      )}
                    </div>
                  )
                })}

                {[...hidden.entries()].map(([startMin, list]) => {
                  const w = 100 / MAX_COLS
                  return (
                    <button key={'more-' + startMin}
                      onClick={(e) => { e.stopPropagation(); setOverflow({ key, startMin, list }) }}
                      className="absolute rounded-md text-[11px] font-semibold z-[2] hover:brightness-125"
                      style={{ top: (startMin / 60) * HOUR_PX, height: 22, left: `calc(${(MAX_COLS - 1) * w}% + 1px)`, width: `calc(${w}% - 3px)`, background: '#2A3547', color: '#E3E8EE' }}>
                      +{list.length}
                    </button>
                  )
                })}

                {overflow && overflow.key === key && (
                  <div className="absolute z-30 left-1 right-1 rounded-lg border border-[#2A3547] shadow-2xl p-1.5 max-h-72 overflow-y-auto"
                    style={{ top: (overflow.startMin / 60) * HOUR_PX + 24, background: '#151B23' }}
                    onClick={e => e.stopPropagation()}>
                    {overflow.list.map(it => it.type === 'gcal' ? (
                      <a key={it.id} href={it.e.htmlLink || '#'} target="_blank" rel="noopener noreferrer"
                        className="block px-2 py-1.5 rounded hover:bg-[#1A2130] text-xs text-white truncate">
                        <span className="text-[#8AB4F8] mr-1">{shortTime(it.start)}</span>{it.e.summary}
                      </a>
                    ) : (
                      <button key={it.id} onClick={() => { setOverflow(null); onReminderClick?.(it.r) }}
                        className="w-full text-left px-2 py-1.5 rounded hover:bg-[#1A2130] text-xs text-white truncate">
                        <span className="text-[#8899AA] mr-1">{shortTime(it.start)}</span>{reminderTitle(it.r, nameOf(it.r))}
                      </button>
                    ))}
                  </div>
                )}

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

// Accent color per task type so you can tell them apart at a glance.
function taskColor(type) {
  if (type === 'Policy effective') return '#2DD4BF'   // teal
  if (/check-in/.test(type))       return '#34D399'   // green
  if (type === 'Birthday')         return '#F472B6'   // pink
  if (type === 'ACA payment')      return '#FBBF24'   // amber
  if (type === 'Call')             return '#60A5FA'   // blue
  return '#A78BFA'                                     // purple (task/other)
}

// Day-only reminder in the task strip. Big, colored, hard to miss:
// colored type label on top, lead name in bold white below, a large
// circle to check it off. Overdue = red. Done = faded + crossed out.
// Click to open/edit (add a time there); drag onto the grid to give it a time.
function TaskChip({ r, lead, onOpen, onToggle }) {
  const done = !!r.done_at
  const overdue = !done && r.due_at && isPast(new Date(new Date(r.due_at).setHours(23, 59, 59, 999)))
  const type = reminderType(r)
  const color = overdue ? '#F87171' : taskColor(type)
  const name = lead ? ([lead.first_name, lead.last_name].filter(Boolean).join(' ').trim() || lead.phone) : ''
  const note = cleanReminderNote(r.note)
  const main = name || note || type
  return (
    <div draggable={!done}
      onDragStart={(e) => {
        e.dataTransfer.setData('text/reminder-id', r.id)
        e.dataTransfer.setData('text/grab-offset', '0')
        e.dataTransfer.effectAllowed = 'move'
      }}
      className="group flex items-center gap-2 pl-2 pr-1.5 py-1.5 rounded-md cursor-pointer transition-colors"
      style={{
        background: done ? '#11161D' : color + '1F',
        border: `1px solid ${done ? '#1A2130' : color + '66'}`,
        borderLeft: `4px solid ${done ? '#2A3547' : color}`,
        opacity: done ? 0.45 : 1,
      }}
      title={`${reminderTitle(r, lead)}${note && name ? ' — ' + note : ''}\nClick to edit · drag onto the calendar to give it a time`}
      onClick={onOpen}>
      <button onClick={(e) => { e.stopPropagation(); onToggle() }}
        className="w-[18px] h-[18px] rounded-full border-2 flex items-center justify-center flex-shrink-0 hover:scale-110 transition-transform"
        style={{ borderColor: done ? '#5A6A7A' : color, background: done ? '#5A6A7A' : 'transparent' }}
        title={done ? 'Mark not done' : 'Mark done'}>
        {done && <Check size={11} className="text-[#0B0F14]" strokeWidth={3} />}
      </button>
      <div className="min-w-0 flex-1 leading-tight" style={{ textDecoration: done ? 'line-through' : 'none' }}>
        <p className="text-[10px] font-bold uppercase tracking-wide truncate" style={{ color: done ? '#5A6A7A' : color }}>
          {overdue ? `Overdue · ${type}` : type}
        </p>
        <p className="text-[13px] font-semibold text-white truncate">{main}</p>
      </div>
      {!done && <Clock size={12} className="flex-shrink-0 text-[#8899AA] opacity-0 group-hover:opacity-100" />}
    </div>
  )
}

function EventText({ title, time, height }) {
  if (height < 34) {
    return (
      <p className="text-[11px] leading-[18px] truncate">
        <span className="font-semibold">{title}</span><span className="opacity-75">, {time}</span>
      </p>
    )
  }
  return (
    <div className="pt-0.5 leading-tight">
      <p className="text-[11px] font-semibold truncate">{title}</p>
      <p className="text-[11px] opacity-75 truncate">{time}</p>
    </div>
  )
}
