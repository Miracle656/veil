'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import type { Wrapped } from '@/lib/wrapped/types'
import { shareText } from '@/lib/wrapped/copy'
import { SITE_URL, WALLET_URL } from '@/lib/site'
import { Drape, buildCards } from './cards'
import { renderShareImage } from './shareImage'

const PAGE_URL = `${SITE_URL}/wrapped`

/**
 * Plays the cards like a story: a bar per card along the top, tap the right
 * side to go on, the left to go back, hold to pause. Arrow keys and space do
 * the same, for the people reading at a desk.
 */
export function Story({ wrapped, onClose }: { wrapped: Wrapped; onClose: () => void }) {
  const [index, setIndex] = useState(0)
  const [paused, setPaused] = useState(false)
  const [busy, setBusy] = useState(false)
  const [copied, setCopied] = useState(false)

  const saveImage = useCallback(async () => {
    setBusy(true)
    try {
      const blob = await renderShareImage(wrapped)
      const file = new File([blob], `stellar-wrapped-${wrapped.year}.png`, { type: 'image/png' })
      // Phones get the share sheet with the picture attached; desktops get a download.
      if (navigator.canShare?.({ files: [file] })) {
        await navigator.share({ files: [file], text: `${shareText(wrapped)} ${PAGE_URL}` }).catch(() => {})
      } else {
        const url = URL.createObjectURL(blob)
        const a = document.createElement('a')
        a.href = url
        a.download = file.name
        a.click()
        setTimeout(() => URL.revokeObjectURL(url), 5000)
      }
    } finally {
      setBusy(false)
    }
  }, [wrapped])

  const copyLink = useCallback(async () => {
    // The address rides after the #, which browsers never send to a server.
    await navigator.clipboard?.writeText(`${PAGE_URL}#${wrapped.address}`).catch(() => {})
    setCopied(true)
    setTimeout(() => setCopied(false), 2200)
  }, [wrapped.address])

  const cards = buildCards(wrapped, {
    onSaveImage: saveImage,
    onCopyLink: copyLink,
    onRestart: onClose,
    postHref: `https://x.com/intent/post?text=${encodeURIComponent(shareText(wrapped))}&url=${encodeURIComponent(PAGE_URL)}`,
    busy,
    copied,
    tryHref: WALLET_URL,
  })
  const last = cards.length - 1
  const card = cards[Math.min(index, last)]

  const next = useCallback(() => setIndex((i) => Math.min(i + 1, last)), [last])
  const back = useCallback(() => setIndex((i) => Math.max(i - 1, 0)), [])

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === 'ArrowRight' || e.key === ' ') {
        e.preventDefault()
        next()
      } else if (e.key === 'ArrowLeft') back()
      else if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [next, back, onClose])

  // A press that turns into a hold is a pause, not a tap.
  const heldSince = useRef(0)
  const wasHold = useRef(false)
  const press = () => {
    heldSince.current = performance.now()
    wasHold.current = false
    setPaused(true)
  }
  const release = () => {
    wasHold.current = performance.now() - heldSince.current > 320
    setPaused(false)
  }
  const tap = (go: () => void) => () => {
    if (wasHold.current) {
      wasHold.current = false
      return
    }
    go()
  }

  return (
    <div className={`sw-sheet ${card.theme} ${paused ? 'sw-paused' : ''}`}>
      <div className="sw-zones" onPointerDown={press} onPointerUp={release} onPointerCancel={release} onPointerLeave={() => setPaused(false)}>
        <button type="button" className="back" aria-label="Previous" onClick={tap(back)} />
        <button type="button" className="next" aria-label="Next" onClick={tap(next)} />
      </div>

      <AnimatePresence initial={false}>
        <motion.div
          key={card.id}
          style={{ position: 'absolute', inset: 0, zIndex: 3, pointerEvents: 'none' }}
          initial={{ opacity: 0, scale: 1.05 }}
          animate={{ opacity: 1, scale: 1 }}
          exit={{ opacity: 0, scale: 0.97 }}
          transition={{ duration: 0.45, ease: [0.22, 1, 0.36, 1] }}
        >
          {card.node}
        </motion.div>
      </AnimatePresence>

      <div className="sw-grain" aria-hidden />

      <div className="sw-top">
        <div className="sw-bars" aria-hidden>
          {cards.map((c, i) => (
            <div key={c.id} className={`sw-bar ${i < index ? 'done' : i === index ? `live ${c.hold ? 'hold' : ''}` : ''}`}>
              <i
                key={i === index ? `live-${index}` : 'idle'}
                style={{ ['--dur' as string]: `${c.seconds ?? 7.5}s` }}
                onAnimationEnd={i === index && !c.hold ? next : undefined}
              />
            </div>
          ))}
        </div>
        <div className="sw-brand">
          <span>
            <Drape />
            Stellar Wrapped <em>by Veil</em>
          </span>
          <button type="button" className="sw-x" aria-label="Close" onClick={onClose}>
            ×
          </button>
        </div>
      </div>

      {card.hint && index !== last && <div className="sw-hint">{card.hint}</div>}
      {wrapped.sample && index !== last && !card.hint && <div className="sw-hint" style={{ animation: 'none' }}>Sample account · not real data</div>}
    </div>
  )
}
