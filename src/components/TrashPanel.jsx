import { useState, useEffect } from 'react'
import { Trash2, RotateCcw, Phone, Mail, Calendar, Loader2, AlertTriangle } from 'lucide-react'
import { useApp } from '../context/AppContext'
import { format, formatDistanceToNow } from 'date-fns'

// Trash — shows leads that have been soft-deleted in the last 30 days.
// Admin-only. Each row has a Restore button that nulls deleted_at and
// brings the lead back into active circulation. After 30 days you can
// permanently delete (scheduled cleanup not included here — build later).
export default function TrashPanel() {
  const { listTrashedLeads, restoreLead, profile } = useApp()
  const [rows, setRows] = useState(null)   // null = loading, [] = empty
  const [working, setWorking] = useState(null)  // id being restored
  const [msg, setMsg] = useState(null)

  const load = async () => {
    setRows(null)
    try {
      const r = await listTrashedLeads()
      setRows(Array.isArray(r) ? r : [])
    } catch (e) {
      console.error('[trash] load failed', e)
      setRows([])
    }
  }
  useEffect(() => { load() }, [])

  const restore = async (lead) => {
    if (working) return
    const label = `${lead.first_name || ''} ${lead.last_name || ''}`.trim() || lead.phone || 'lead'
    if (!confirm(`Restore ${label}? They'll reappear in your Leads list.`)) return
    setWorking(lead.id)
    try {
      const ok = await restoreLead(lead.id)
      if (ok) {
        setRows(prev => (prev || []).filter(l => l.id !== lead.id))
        setMsg({ type: 'success', text: `Restored ${label}.` })
      } else {
        setMsg({ type: 'error', text: `Restore failed for ${label}.` })
      }
    } finally {
      setWorking(null)
      setTimeout(() => setMsg(null), 4000)
    }
  }

  if (profile?.role !== 'admin') return null  // belt-and-suspenders: UI gate too

  return (
    <div className="rounded-xl border border-[#1A2130] p-5" style={{ background: '#0D1117' }}>
      <div className="flex items-start justify-between mb-4 gap-3">
        <div>
          <h2 className="text-xs font-mono uppercase tracking-wider text-[#5A6A7A] flex items-center gap-2">
            <Trash2 size={12} /> Trash
          </h2>
          <p className="text-xs text-[#3A4A5A] mt-1">
            Soft-deleted leads from the last 30 days. Restore any of them with one click.
          </p>
        </div>
        <button onClick={load} className="text-xs text-[#5A6A7A] hover:text-white">Refresh</button>
      </div>

      {msg && (
        <div className={`mb-3 px-3 py-2 rounded-lg flex items-center gap-2 text-xs ${
          msg.type === 'success' ? 'bg-emerald-500/10 text-emerald-400 border border-emerald-500/20'
          : 'bg-red-500/10 text-red-400 border border-red-500/20'
        }`}>
          {msg.type === 'success' ? <RotateCcw size={12} /> : <AlertTriangle size={12} />}
          {msg.text}
        </div>
      )}

      {rows === null && (
        <p className="text-xs text-[#5A6A7A]"><Loader2 size={11} className="inline animate-spin mr-1" /> Loading…</p>
      )}
      {rows && rows.length === 0 && (
        <p className="text-xs text-[#5A6A7A]">No deleted leads.</p>
      )}
      {rows && rows.length > 0 && (
        <div className="divide-y divide-[#1A2130]">
          {rows.map(lead => {
            const name = `${lead.first_name || ''} ${lead.last_name || ''}`.trim() || '—'
            let agoLabel = ''
            try { agoLabel = formatDistanceToNow(new Date(lead.deleted_at), { addSuffix: true }) } catch {}
            return (
              <div key={lead.id} className="py-2.5 flex items-center gap-3">
                <div className="flex-1 min-w-0">
                  <p className="text-sm text-white truncate">{name}</p>
                  <div className="flex items-center gap-3 text-[11px] text-[#5A6A7A] font-mono mt-0.5">
                    {lead.phone && <span className="flex items-center gap-1"><Phone size={9} />{lead.phone}</span>}
                    {lead.email && <span className="flex items-center gap-1 truncate"><Mail size={9} />{lead.email}</span>}
                    <span className="flex items-center gap-1"><Calendar size={9} />deleted {agoLabel}</span>
                  </div>
                </div>
                <button onClick={() => restore(lead)} disabled={working === lead.id}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs border border-[#00E5C340] text-[#00E5C3] hover:bg-[#00E5C315] disabled:opacity-40">
                  {working === lead.id ? <Loader2 size={11} className="animate-spin" /> : <RotateCcw size={11} />}
                  Restore
                </button>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
