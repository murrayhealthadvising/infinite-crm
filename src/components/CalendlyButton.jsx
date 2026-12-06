import { useState, useEffect, useRef } from 'react'
import { createPortal } from 'react-dom'
import { Calendar, ExternalLink, Settings as Cog, Copy, Check, X } from 'lucide-react'
import { useApp } from '../context/AppContext'
import { timezoneFor, tzLabelFor } from '../lib/timezone'

// Per-agent Calendly links stored in localStorage. Shape:
//   { default: { label, url }, extras: [{ label, url }] }
// Settings → Calendly panel writes; this button reads. localStorage keeps
// configuration personal-per-device which is fine for booking links.
const KEY = (uid) => `calendly:${uid || 'anon'}`

export function loadCalendlyLinks(uid) {
  try {
    const raw = localStorage.getItem(KEY(uid))
    if (!raw) return { default: { label: '', url: '' }, extras: [] }
    const j = JSON.parse(raw)
    return {
      default: { label: j?.default?.label || 'Book a time', url: j?.default?.url || '' },
      extras: Array.isArray(j?.extras) ? j.extras.filter(x => x && x.url) : [],
    }
  } catch { return { default: { label: '', url: '' }, extras: [] } }
}
export function saveCalendlyLinks(uid, payload) {
  try { localStorage.setItem(KEY(uid), JSON.stringify(payload)) } catch {}
}

// Add ?name= and ?email= query params to a Calendly URL — used as a fallback
// when the in-app popup widget can't load (offline, blocked, etc.). The
// preferred path uses Calendly's official popup widget instead so booking
// happens IN-APP rather than in a new browser tab.
function withPrefill(url, lead) {
  if (!url) return ''
  try {
    const u = new URL(url)
    const name = [lead?.first_name, lead?.last_name].filter(Boolean).join(' ').trim() || lead?.name || ''
    if (name) u.searchParams.set('name', name)
    if (lead?.email) u.searchParams.set('email', lead.email)
    return withLeadTimezone(u.toString(), lead)
  } catch { return url }
}

// Append `?timezone=<IANA>` so Calendly opens preselected to the LEAD's zone
// instead of the agent's browser zone. Without this an agent in FL (Eastern)
// booking William in TX (Central) sees Eastern times, which is confusing and
// leads to appointments that make sense for the agent but not the prospect.
// Calendly's URL parameter documentation lists `timezone` as an accepted
// override — safe no-op if we don't know the lead's zone.
function withLeadTimezone(url, lead) {
  if (!url) return ''
  const tz = timezoneFor(lead)
  if (!tz) return url
  try {
    const u = new URL(url)
    u.searchParams.set('timezone', tz)
    return u.toString()
  } catch { return url }
}

// Lazy-load Calendly's official widget script + CSS the first time someone
// clicks Book. We only load it on demand so it doesn't slow first paint for
// agents who never book through the CRM.
let calendlyLoadPromise = null
function loadCalendlyWidget() {
  if (typeof window === 'undefined') return Promise.resolve(null)
  if (window.Calendly && typeof window.Calendly.initPopupWidget === 'function') return Promise.resolve(window.Calendly)
  if (calendlyLoadPromise) return calendlyLoadPromise
  calendlyLoadPromise = new Promise((resolve, reject) => {
    try {
      if (!document.querySelector('link[href*="calendly.com/assets/external/widget.css"]')) {
        const css = document.createElement('link')
        css.rel = 'stylesheet'
        css.href = 'https://assets.calendly.com/assets/external/widget.css'
        document.head.appendChild(css)
      }
      if (document.querySelector('script[src*="calendly.com/assets/external/widget.js"]')) {
        // already in flight — wait for window.Calendly
        const start = Date.now()
        const iv = setInterval(() => {
          if (window.Calendly) { clearInterval(iv); resolve(window.Calendly) }
          else if (Date.now() - start > 8000) { clearInterval(iv); reject(new Error('Calendly load timeout')) }
        }, 100)
        return
      }
      const s = document.createElement('script')
      s.src = 'https://assets.calendly.com/assets/external/widget.js'
      s.async = true
      s.onload = () => resolve(window.Calendly || null)
      s.onerror = () => { calendlyLoadPromise = null; reject(new Error('Calendly script failed')) }
      document.head.appendChild(s)
    } catch (e) { calendlyLoadPromise = null; reject(e) }
  })
  return calendlyLoadPromise
}

// Copy text with a fallback for browsers/contexts where the async Clipboard
// API is unavailable or rejects (e.g. focus is inside an iframe).
async function copyText(value) {
  try { await navigator.clipboard.writeText(value); return true } catch {}
  try {
    const ta = document.createElement('textarea')
    ta.value = value
    ta.style.position = 'fixed'; ta.style.opacity = '0'
    document.body.appendChild(ta); ta.select()
    const ok = document.execCommand('copy')
    document.body.removeChild(ta)
    return ok
  } catch { return false }
}

// Our own booking window. Calendly's official popup widget closes itself on
// ANY click outside its iframe — including clicks on the Lead Info copy
// panel — and no amount of event-blocking reliably stops it. So we don't use
// their popup anymore: we open Calendly as a plain embedded iframe inside a
// modal WE control, with the lead-info copy panel built into the same
// window. Clicking Copy can't close anything. Close only with X / Esc /
// clicking the dark backdrop.
function CalendlyModal({ url, lead, onClose }) {
  const [copied, setCopied] = useState('')

  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    const prevOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      window.removeEventListener('keydown', onKey)
      document.body.style.overflow = prevOverflow
    }
  }, [onClose])

  // Embed URL — prefilled name/email + lead timezone, flagged as an inline
  // embed so Calendly renders without its own page chrome.
  const src = (() => {
    try {
      const u = new URL(withPrefill(url, lead))
      u.searchParams.set('embed_type', 'Inline')
      u.searchParams.set('embed_domain', window.location.hostname)
      u.searchParams.set('hide_gdpr_banner', '1')
      return u.toString()
    } catch { return withPrefill(url, lead) }
  })()

  const name = [lead?.first_name, lead?.last_name].filter(Boolean).join(' ').trim() || lead?.name || ''
  const rawDigits = String(lead?.phone || '').replace(/\D/g, '')
  const phoneDigits = rawDigits.length === 11 && rawDigits.startsWith('1') ? rawDigits.slice(1) : rawDigits
  const phonePretty = phoneDigits.length === 10
    ? `(${phoneDigits.slice(0,3)}) ${phoneDigits.slice(3,6)}-${phoneDigits.slice(6)}`
    : String(lead?.phone || '')

  const copy = async (label, value) => {
    if (!value) return
    if (await copyText(value)) {
      setCopied(label)
      setTimeout(() => setCopied(c => (c === label ? '' : c)), 1300)
    }
  }

  const rows = [
    { label: 'Name',  value: name },
    { label: 'Phone', value: phonePretty, altValue: phoneDigits.length === 10 ? phoneDigits : '' },
    { label: 'Email', value: lead?.email || '' },
    { label: 'State', value: lead?.state || '' },
    { label: 'Zip',   value: lead?.zip || '' },
    { label: 'DOB',   value: lead?.dob ? formatDOB(lead.dob) : '' },
  ].filter(r => r.value)

  return createPortal(
    <div className="fixed inset-0 z-[10000] flex items-center justify-center p-4" style={{ background: 'rgba(0,0,0,0.65)' }}
      onClick={onClose}>
      <div className="flex gap-3 items-stretch w-full max-w-[1180px]" style={{ height: 'min(88vh, 820px)' }}
        onClick={e => e.stopPropagation()}>
        {/* Calendly */}
        <div className="flex-1 min-w-0 rounded-xl overflow-hidden relative shadow-2xl" style={{ background: '#fff' }}>
          <iframe title="Book with Calendly" src={src}
            className="w-full h-full block" style={{ border: 0 }} />
        </div>

        {/* Lead info — click any row to copy */}
        <div className="w-[270px] flex-shrink-0 rounded-xl border border-[#1A2130] shadow-2xl overflow-hidden flex flex-col"
          style={{ background: '#0E1318' }}>
          <div className="flex items-center justify-between px-3 py-2.5 border-b border-[#1A2130]" style={{ background: '#111820' }}>
            <div>
              <p className="text-[10px] font-mono uppercase tracking-wider text-[#00E5C3]">Lead info</p>
              <p className="text-[10px] text-[#5A6A7A] mt-0.5">Click to copy</p>
            </div>
            <button onClick={onClose} title="Close (Esc)"
              className="p-1.5 rounded hover:bg-[#1A2130] text-[#8899AA] hover:text-white">
              <X size={16} />
            </button>
          </div>
          {tzLabelFor(lead) && (
            <div className="px-3 py-1.5 border-b border-[#1A2130] flex items-center gap-1.5" style={{ background: '#0A1015' }}>
              <span className="text-[9px] uppercase tracking-wider text-[#5A6A7A]">Times in</span>
              <span className="text-[10px] font-mono text-[#00E5C3]">{tzLabelFor(lead)}</span>
              <span className="text-[9px] text-[#3A4A5A]">· lead's local zone</span>
            </div>
          )}
          <div className="p-2 space-y-1 overflow-y-auto">
            {rows.map(r => (
              <div key={r.label} className="flex items-stretch gap-1">
                <button onClick={() => copy(r.label, r.value)}
                  className="flex-1 flex items-center justify-between gap-2 px-2 py-2 rounded-md hover:bg-[#1A2130] transition-colors text-left"
                  title={`Copy ${r.label.toLowerCase()}`}>
                  <div className="min-w-0 flex-1">
                    <p className="text-[9px] uppercase tracking-wider text-[#5A6A7A] leading-none mb-1">{r.label}</p>
                    <p className="text-[13px] text-white truncate">{r.value}</p>
                  </div>
                  {copied === r.label
                    ? <span className="flex items-center gap-1 text-[10px] text-[#00E5C3] flex-shrink-0"><Check size={12} /> Copied</span>
                    : <Copy size={12} className="text-[#5A6A7A] flex-shrink-0" />}
                </button>
                {r.altValue && r.altValue !== r.value && (
                  <button onClick={() => copy(r.label + ' digits', r.altValue)}
                    className="px-2 rounded-md hover:bg-[#1A2130] transition-colors text-[10px] text-[#5A6A7A] hover:text-white"
                    title="Copy digits only (no formatting)">
                    {copied === r.label + ' digits' ? <Check size={11} className="text-[#00E5C3]" /> : '#'}
                  </button>
                )}
              </div>
            ))}
          </div>
          <div className="mt-auto p-2 border-t border-[#1A2130]">
            <a href={withPrefill(url, lead)} target="_blank" rel="noopener noreferrer"
              className="flex items-center justify-center gap-1.5 py-1.5 rounded-md text-[11px] text-[#8899AA] hover:text-white hover:bg-[#1A2130]">
              <ExternalLink size={11} /> Open in new tab instead
            </a>
          </div>
        </div>
      </div>
    </div>,
    document.body
  )
}

function formatDOB(dob) {
  if (!dob) return ''
  // Handles YYYY-MM-DD (from date columns) — displayed as MM/DD/YYYY like the rest of the app.
  const m = String(dob).match(/^(\d{4})-(\d{2})-(\d{2})/)
  if (m) return `${m[2]}/${m[3]}/${m[1]}`
  return String(dob)
}

export default function CalendlyButton({ lead }) {
  const { user } = useApp()
  const [open, setOpen] = useState(false)
  const [modalUrl, setModalUrl] = useState(null)   // Calendly URL open in our booking window
  const [links, setLinks] = useState(() => loadCalendlyLinks(user?.id))
  const ref = useRef(null)

  // Re-read when user changes (login switch) or when the dropdown opens
  // (so Settings edits are picked up without a hard reload).
  useEffect(() => { setLinks(loadCalendlyLinks(user?.id)) }, [user?.id])
  useEffect(() => { if (open) setLinks(loadCalendlyLinks(user?.id)) }, [open, user?.id])

  // Click-outside to close
  useEffect(() => {
    if (!open) return
    const onClick = e => { if (ref.current && !ref.current.contains(e.target)) setOpen(false) }
    document.addEventListener('mousedown', onClick)
    return () => document.removeEventListener('mousedown', onClick)
  }, [open])

  const all = [
    ...(links.default?.url ? [{ label: links.default.label || 'Default', url: links.default.url }] : []),
    ...(links.extras || []),
  ]
  const hasLinks = all.length > 0
  const onlyOne = all.length === 1

  // Phones/tablets → open Calendly in the system browser (embedded
  // calendars are cramped on a phone). Laptop → our own booking window.
  const isMobile = () => {
    if (typeof navigator === 'undefined') return false
    const ua = navigator.userAgent || ''
    const narrow = typeof window !== 'undefined' && window.innerWidth < 768
    return narrow || /iPhone|iPad|iPod|Android|Mobile/i.test(ua)
  }

  const openLink = (url) => {
    if (!url) return
    setOpen(false)
    if (isMobile()) {
      const fallback = withPrefill(url, lead)
      if (fallback) window.open(fallback, '_blank', 'noopener,noreferrer')
      return
    }
    setModalUrl(url)
  }

  // Booking window (portal) — rendered alongside any button variant.
  const copyPanel = modalUrl ? (
    <CalendlyModal url={modalUrl} lead={lead} onClose={() => setModalUrl(null)} />
  ) : null

  // Zero-config state — button still visible, just sends to Settings
  if (!hasLinks) {
    return (
      <>
        <a href="/settings#calendly" title="Set up your Calendly links in Settings"
          className="flex items-center gap-1.5 px-3 py-2 rounded-lg border border-dashed border-[#1A2130] text-sm text-[#5A6A7A] hover:text-white hover:border-[#2A3547]">
          <Calendar size={13} /> Book
        </a>
        {copyPanel}
      </>
    )
  }

  // One link — click goes straight to it (no dropdown)
  if (onlyOne) {
    return (
      <>
        <button onClick={() => openLink(all[0].url)}
          title={`Book ${all[0].label} (prefilled with this lead's name/email)`}
          className="flex items-center gap-1.5 px-3 py-2 rounded-lg border border-[#1A2130] text-sm text-[#8899AA] hover:text-white hover:border-[#2A3547]">
          <Calendar size={13} /> Book
        </button>
        {copyPanel}
      </>
    )
  }

  return (
    <div ref={ref} className="relative">
      <button onClick={() => setOpen(o => !o)}
        title="Pick which Calendly link to send"
        className="flex items-center gap-1.5 px-3 py-2 rounded-lg border border-[#1A2130] text-sm text-[#8899AA] hover:text-white hover:border-[#2A3547]">
        <Calendar size={13} /> Book
      </button>
      {open && (
        <div className="absolute right-0 top-full mt-1 w-64 rounded-xl border border-[#1A2130] overflow-hidden z-20 shadow-xl" style={{ background: '#0E1318' }}>
          <div className="px-3 py-2 border-b border-[#1A2130]">
            <p className="text-[10px] font-mono uppercase tracking-wider text-[#3B82F6]">Send Calendly link</p>
            <p className="text-[10px] text-[#3A4A5A] mt-0.5">Opens prefilled with this lead</p>
          </div>
          {all.map((l, i) => (
            <button key={i} onClick={() => openLink(l.url)}
              className="w-full flex items-center justify-between gap-2 px-3 py-2 text-left hover:bg-[#1A2130] transition-colors">
              <span className="text-xs text-white truncate">{l.label}</span>
              <ExternalLink size={11} className="text-[#5A6A7A] flex-shrink-0" />
            </button>
          ))}
          <div className="border-t border-[#1A2130] px-3 py-2">
            <a href="/settings#calendly" className="text-[10px] text-[#5A6A7A] hover:text-white inline-flex items-center gap-1">
              <Cog size={10} /> Manage links
            </a>
          </div>
        </div>
      )}
      {copyPanel}
    </div>
  )
}
