import { useEffect, useRef, useState, useMemo } from 'react'

// Tiny virtual-list — only renders items whose row would be visible in the
// scroll container, plus a small overscan buffer. Drop-in replacement for
// `items.map(renderItem)` when `items` is long enough that having every row
// in the DOM is expensive (Leads list can have 2000+ at a time).
//
// Not a full windowing library — we intentionally keep it under 100 lines
// so there's nothing to update later. Trade-offs:
//   • Estimates every row at `itemHeight` px. Variable-height rows work
//     visually but scroll position may drift slightly during a flurry of
//     resize events. For our lead cards (~280px each, within ±40px) this
//     is invisible in practice.
//   • Requires a fixed-height scroll container passed as `scrollRef`.
//
// API:
//   <VirtualList
//     scrollRef={listScrollRef}
//     items={filtered}
//     itemHeight={280}
//     overscan={6}
//     renderItem={(item, index) => <LeadCard key={item.id} lead={item} />}
//     spacerGap={12}  // match parent's space-y-3 in px
//   />

export default function VirtualList({
  scrollRef,
  items,
  itemHeight = 280,
  overscan  = 6,
  renderItem,
  spacerGap = 0,
}) {
  const [range, setRange] = useState({ start: 0, end: 20 })
  // Each row's reserved slot = estimated height + the gap between rows (the
  // parent's `space-y-N` class creates gaps as margin-top on all but the
  // first child — we count it toward the row's slot so math stays simple).
  const rowSlot = itemHeight + spacerGap

  useEffect(() => {
    const el = scrollRef?.current
    if (!el) return
    let rafId = 0
    const compute = () => {
      const top    = el.scrollTop
      const height = el.clientHeight
      const first  = Math.max(0, Math.floor(top / rowSlot) - overscan)
      const last   = Math.min(items.length, Math.ceil((top + height) / rowSlot) + overscan)
      setRange(prev => (prev.start === first && prev.end === last) ? prev : { start: first, end: last })
    }
    const onScroll = () => {
      if (rafId) return
      rafId = requestAnimationFrame(() => { rafId = 0; compute() })
    }
    compute()
    el.addEventListener('scroll', onScroll, { passive: true })
    // Also recompute on resize (window + container) — rare but matters when
    // the drawer opens / closes and the viewport changes height.
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(compute) : null
    if (ro) ro.observe(el)
    window.addEventListener('resize', compute)
    return () => {
      el.removeEventListener('scroll', onScroll)
      window.removeEventListener('resize', compute)
      if (ro) ro.disconnect()
      if (rafId) cancelAnimationFrame(rafId)
    }
  }, [scrollRef, items.length, rowSlot, overscan])

  const totalHeight  = items.length * rowSlot
  const topSpacer    = range.start * rowSlot
  const bottomSpacer = Math.max(0, (items.length - range.end) * rowSlot)
  const slice = useMemo(() => items.slice(range.start, range.end), [items, range.start, range.end])

  return (
    <>
      {/* Top phantom spacer — pushes rendered rows down to their logical scroll offset */}
      {topSpacer > 0 && <div aria-hidden style={{ height: topSpacer, flexShrink: 0 }} />}
      {slice.map((item, i) => renderItem(item, range.start + i))}
      {/* Bottom phantom — reserves scroll height for the un-rendered rows below */}
      {bottomSpacer > 0 && <div aria-hidden style={{ height: bottomSpacer, flexShrink: 0 }} />}
      {/* Fallback so total scrollable height matches items.length even if
          renderItem produces zero rows (shouldn't happen but defensive). */}
      {slice.length === 0 && totalHeight > 0 && (
        <div aria-hidden style={{ height: totalHeight }} />
      )}
    </>
  )
}
