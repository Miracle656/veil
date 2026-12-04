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
type Picture = { file: File; url: string; data: string }

function asDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(blob)
  })
}

export function Story({ wrapped, onClose }: { wrapped: Wrapped; onClose: () => void }) {
  const [index, setIndex] = useState(0)
  const [paused, setPaused] = useState(false)
  const [busy, setBusy] = useState(false)
  const [copied, setCopied] = useState(false)

  const [picture, setPicture] = useState<Picture | null>(null)
  const [sheet, setSheet] = useState(false)
  const [note, setNote] = useState('')
  const making = useRef<Promise<Picture> | null>(null)

  /** Draw the picture once and keep it. Every button below works from this one copy. */
  const makePicture = useCallback(() => {
    if (!making.current) {
      making.current = renderShareImage(wrapped)
        .then(async (blob) => {
          const file = new File([blob], `stellar-wrapped-${wrapped.year}.png`, { type: 'image/png' })
          const made = { file, url: URL.createObjectURL(blob), data: await asDataUrl(blob) }
          setPicture(made)
          return made
        })
        .catch((err) => {
          making.current = null
          throw err
        })
    }
    return making.current
  }, [wrapped])

  /**
   * Show the picture with a plain download link under it.
   *
   * This used to open the phone's share sheet straight from the tap. Phones
   * only allow that in the instant after a tap, and drawing the picture took
   * longer, so on many phones nothing happened at all. Inside the X and
   * Telegram browsers there is no share sheet and a scripted download is
   * ignored. A picture on screen can always be saved by pressing on it.
   */
  const saveImage = useCallback(async () => {
    setBusy(true)
    try {
      await makePicture()
      setSheet(true)
    } catch {
      setNote('The picture could not be made. Try again.')
    } finally {
      setBusy(false)
    }
  }, [makePicture])

  const sharePicture = useCallback(async () => {
    if (!picture) return
    await navigator.share({ files: [picture.file], text: `${shareText(wrapped)} ${PAGE_URL}` }).catch(() => {})
  }, [picture, wrapped])

  /**
   * A link to X can carry words and a web address, never a picture. So on a
   * phone this hands the picture to the share sheet, where X is one of the
   * choices. On a computer it copies the picture, opens the post, and says to
   * paste.
   */
  const postOnX = useCallback(async () => {
    const intent = `https://x.com/intent/post?text=${encodeURIComponent(shareText(wrapped))}&url=${encodeURIComponent(PAGE_URL)}`
    const phone = window.matchMedia?.('(pointer: coarse)').matches
    if (picture && phone && navigator.canShare?.({ files: [picture.file] })) {
      try {
        await navigator.share({ files: [picture.file], text: `${shareText(wrapped)} ${PAGE_URL}` })
        return
      } catch (err) {
        if ((err as Error)?.name === 'AbortError') return
      }
    }
    let copied = false
    if (picture && typeof ClipboardItem !== 'undefined' && navigator.clipboard?.write) {
      copied = await navigator.clipboard.write([new ClipboardItem({ 'image/png': picture.file })]).then(
        () => true,
        () => false,
      )
    }
    window.open(intent, '_blank', 'noopener')
    setNote(copied ? 'Picture copied. Paste it into your post.' : 'X cannot take a picture from a link. Save the picture, then add it to your post.')
  }, [picture, wrapped])

  const copyLink = useCallback(async () => {
    // The address rides after the #, which browsers never send to a server.
    await navigator.clipboard?.writeText(`${PAGE_URL}#${wrapped.address}`).catch(() => {})
    setCopied(true)
    setTimeout(() => setCopied(false), 2200)
  }, [wrapped.address])

  const cards = buildCards(wrapped, {
    onSaveImage: saveImage,
    onCopyLink: copyLink,
    onPostX: postOnX,
    note,
    onRestart: onClose,
    postHref: `https://x.com/intent/post?text=${encodeURIComponent(shareText(wrapped))}&url=${encodeURIComponent(PAGE_URL)}`,
    busy,
    copied,
    tryHref: WALLET_URL,
  })
  const last = cards.length - 1
  const card = cards[Math.min(index, last)]

  // Drawn as soon as the last card is reached, so the buttons there act at once.
  useEffect(() => {
    if (index === last) void makePicture().catch(() => {})
  }, [index, last, makePicture])
  useEffect(() => () => void (picture && URL.revokeObjectURL(picture.url)), [picture])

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

      {sheet && picture && (
        <div className="sw-save" role="dialog" aria-label="Your picture">
          {/* A data address, not a blob: pressing on it to save works in more in-app browsers. */}
          <img src={picture.data} alt={`Your Stellar Wrapped ${wrapped.year} picture`} />
          <p>Press and hold the picture to save it, or use a button.</p>
          <div className="sw-save__row">
            <a className="sw-btn" href={picture.url} download={picture.file.name}>
              Download
            </a>
            {typeof navigator !== 'undefined' && navigator.canShare?.({ files: [picture.file] }) && (
              <button type="button" className="sw-btn" onClick={sharePicture}>
                Share
              </button>
            )}
            <button type="button" className="sw-btn ghost wide" onClick={() => setSheet(false)}>
              Close
            </button>
          </div>
        </div>
      )}

      {card.hint && index !== last && <div className="sw-hint">{card.hint}</div>}
      {wrapped.sample && index !== last && !card.hint && <div className="sw-hint" style={{ animation: 'none' }}>Sample account · not real data</div>}
    </div>
  )
}
