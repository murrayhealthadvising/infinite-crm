import { useState, useEffect, useRef, useMemo } from 'react'
import { createPortal } from 'react-dom'
import { useNavigate } from 'react-router-dom'
import { useApp } from '../context/AppContext'
import { Search, Phone, Mail, ArrowRight, X } from 'lucide-react'
import { displayPhone } from '../lib/phone'

// Cmd+K command palette. Opens from anywhere in the app on Cmd+K (Mac) or
// Ctrl+K (Windows/Linux). Fuzzy-searches across the user's leads by name
// / phone / email / city / campaign and jumps on Enter.
//
// Uses the same phone-aware search as the Leads page (digits-only match
// for phone queries) so "404 444" finds "+1 (404) 444-0999".
//
// Keyboard:
//   Cmd+K / Ctrl+K — open / close
//   Esc            — close
//   ↑ ↓            — move selection
//   Enter          — open the highlighted lead

const PAGE_SIZE = 50  // cap render for perf; refine via search

export default function CommandPalette() {
  const { leads } = useApp()
  const navigate = useNavigate()
  const [open, setOpen] = useState(false)
  const [q, setQ] = useState('')
  const [idx, setIdx] = useState(0)
  const inputRef = useRef(null)

  // Global shortcut. Attached once at mount; toggles open on Cmd/Ctrl+K.
  useEffect(() => {
    const onKey = (e) => {
      const isMeta = e.metaKey || e.ctrlKey
      if (isMeta && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setOpen(o => !o)
      } else if (e.key === 'Escape' && open) {
        setOpen(false)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open])

  // Autofocus input when opening and reset state.
  useEffect(() => {
    if (open) {
      setQ(''); setIdx(0)
      // Next-tick so the input mounts before focus() runs
      setTimeout(() => { try { inputRef.current?.focus() } catch {} }, 0)
    }
  }, [open])

  const results = useMemo(() => {
    const trimmed = q.trim().toLowerCase()
    const digits  = q.replace(/\D/g, '')
    const safe = Array.isArray(leads) ? leads : []
    if (!trimmed) return safe.slice(0, PAGE_SIZE)  // empty query → most-recent
    return safe
      .filter(l => {
        const name = `${l.first_name || ''} ${l.last_name || ''}`.toLowerCase()
        const email = (l.email || '').toLowerCase()
        const city = (l.city || '').toLowerCase()
        const state = (l.state || '').toLowerCase()
        const campaign = (l.campaign || l.source || '').toLowerCase()
        const textMatch = name.includes(trimmed) || email.includes(trimmed) ||
                          city.includes(trimmed) || state.includes(trimmed) ||
                          campaign.includes(trimmed)
        if (textMatch) return true
        if (digits.length >= 3) {
          const phoneDigits = String(l.phone || '').replace(/\D/g, '')
          if (phoneDigits.includes(digits)) return true
        }
        return false
      })
      .slice(0, PAGE_SIZE)
  }, [q, leads])

  // Arrow-key navigation in results
  useEffect(() => {
    if (!open) return
    const onKey = (e) => {
      if (e.key === 'ArrowDown') { e.preventDefault(); setIdx(i => Math.min(i + 1, results.length - 1)) }
      else if (e.key === 'ArrowUp') { e.preventDefault(); setIdx(i => Math.max(i - 1, 0)) }
      else if (e.key === 'Enter') {
        e.preventDefault()
        const hit = results[idx]
        if (hit) { navigate(`/leads/${hit.id}`); setOpen(false) }
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, idx, results, navigate])

  if (!open) return null

  return createPortal(
    <div className="fixed inset-0 z-[9998] flex items-start justify-center pt-24"
      style={{ background: 'rgba(0,0,0,0.6)' }} onClick={() => setOpen(false)}>
      <div className="w-full max-w-xl rounded-xl border border-[#1A2130] overflow-hidden shadow-2xl"
        style={{ background: '#0E1318' }} onClick={e => e.stopPropagation()}>
        <div className="flex items-center gap-2 px-3 py-2.5 border-b border-[#1A2130]">
          <Search size={14} className="text-[#5A6A7A]" />
          <input ref={inputRef} value={q} onChange={e => { setQ(e.target.value); setIdx(0) }}
            placeholder="Search leads by name, phone, email, city…"
            className="flex-1 bg-transparent outline-none text-sm text-white placeholder-[#5A6A7A]" />
          <button onClick={() => setOpen(false)} className="p-1 text-[#5A6A7A] hover:text-white rounded">
            <X size={14} />
          </button>
        </div>
        <div className="max-h-80 overflow-y-auto">
          {results.length === 0 && (
            <p className="text-xs text-[#5A6A7A] text-center py-6">No leads match "{q}"</p>
          )}
          {results.map((lead, i) => {
            const name = `${lead.first_name || ''} ${lead.last_name || ''}`.trim() || '—'
            const sub  = [lead.city, lead.state].filter(Boolean).join(', ')
            const isSel = i === idx
            return (
              <button key={lead.id}
                onMouseEnter={() => setIdx(i)}
                onClick={() => { navigate(`/leads/${lead.id}`); setOpen(false) }}
                className="w-full flex items-center gap-2.5 px-3 py-2 text-left transition-colors"
                style={{ background: isSel ? '#1A2130' : 'transparent' }}>
                <div className="flex-1 min-w-0">
                  <p className="text-sm text-white truncate">{name}</p>
                  <div className="flex items-center gap-2 text-[11px] text-[#5A6A7A] font-mono">
                    {lead.phone && (
                      <span className="flex items-center gap-1"><Phone size={9} />{displayPhone(lead.phone)}</span>
                    )}
                    {lead.email && (
                      <span className="flex items-center gap-1 truncate"><Mail size={9} />{lead.email}</span>
                    )}
                    {sub && <span>· {sub}</span>}
                  </div>
                </div>
                {isSel && <ArrowRight size={12} className="text-[#00E5C3] flex-shrink-0" />}
              </button>
            )
          })}
        </div>
        <div className="flex items-center gap-3 px-3 py-1.5 border-t border-[#1A2130] text-[10px] text-[#5A6A7A] font-mono">
          <span>↑↓ navigate</span>
          <span>↵ open</span>
          <span>esc close</span>
          <span className="ml-auto">⌘K to toggle</span>
        </div>
      </div>
    </div>,
    document.body
  )
}
