import { useEffect, useState, useMemo } from 'react'
import { useNavigate } from 'react-router-dom'
import { Clock } from 'lucide-react'
import { useApp } from '../context/AppContext'
import { getRecentLeadIds } from '../lib/recentLeads'

// Horizontal strip of the last 5-10 leads the agent opened. Shown above
// the Leads list so coming back from a call / lunch / Slack is a one-tap
// resume instead of a search. Hidden when empty.
//
// Reads the local-storage list that LeadDetail populates on every mount.
// Cross-references the current leads array so stale (deleted) IDs drop
// off automatically.
export default function RecentlyWorkedBar() {
  const { user, leads } = useApp()
  const navigate = useNavigate()
  const [ids, setIds] = useState([])

  // Reload the ID list whenever the user switches or the window is
  // focused — covers coming back from another tab / another device.
  useEffect(() => {
    if (!user?.id) { setIds([]); return }
    const read = () => setIds(getRecentLeadIds(user.id))
    read()
    window.addEventListener('focus', read)
    window.addEventListener('storage', read)  // multi-tab sync
    return () => {
      window.removeEventListener('focus', read)
      window.removeEventListener('storage', read)
    }
  }, [user?.id])

  const items = useMemo(() => {
    if (!Array.isArray(leads) || ids.length === 0) return []
    const byId = new Map(leads.map(l => [l.id, l]))
    return ids.map(id => byId.get(id)).filter(Boolean).slice(0, 7)
  }, [ids, leads])

  if (items.length === 0) return null

  return (
    <div className="flex items-center gap-2 px-3 md:px-6 pb-2 overflow-x-auto"
      style={{ scrollbarWidth: 'none', msOverflowStyle: 'none', WebkitOverflowScrolling: 'touch' }}>
      <span className="flex items-center gap-1 text-[10px] font-mono uppercase tracking-wider text-[#3A4A5A] flex-shrink-0">
        <Clock size={10} /> Recent
      </span>
      {items.map(lead => {
        const name = `${lead.first_name || ''} ${lead.last_name || ''}`.trim() || '—'
        return (
          <button key={lead.id}
            onClick={() => navigate(`/leads/${lead.id}`)}
            title={name}
            className="flex-shrink-0 px-2.5 py-1 rounded-full text-xs text-[#C0D0E0] hover:text-white transition-colors border max-w-[160px] truncate"
            style={{ borderColor: '#1A2130', background: '#0D1117' }}>
            {name}
          </button>
        )
      })}
    </div>
  )
}
