'use client'

import { useEffect, useRef, useState } from 'react'

import { Sheet } from '@/components/ui/Sheet'
import { parseQrValue } from '@/lib/sep7'

interface QrScannerProps {
  onScan: (address: string) => void
  /** What else than an address or a request this screen can read, and what to call it. */
  also?: { is: (value: string) => boolean; name: string }
  onClose: () => void
}

// BarcodeDetector is not yet in the standard TS lib — declare minimally.
interface BarcodeDetectorResult {
  rawValue: string
}
interface BarcodeDetectorApi {
  detect(source: HTMLVideoElement): Promise<BarcodeDetectorResult[]>
}
declare const BarcodeDetector: {
  new(options: { formats: string[] }): BarcodeDetectorApi
}

export function isValidStellarAddress(addr: string): boolean {
  return (addr.startsWith('G') || addr.startsWith('C')) && addr.length === 56
}

export function isRecognizedQrValue(raw: string): boolean {
  const trimmed = raw.trim()
  return isValidStellarAddress(trimmed) || parseQrValue(trimmed) !== null
}

export function QrScanner({ onScan, onClose, also }: QrScannerProps) {
  const takes = useRef((value: string) => isRecognizedQrValue(value))
  takes.current = (value) => isRecognizedQrValue(value) || also?.is(value) === true
  const videoRef = useRef<HTMLVideoElement>(null)
  const streamRef = useRef<MediaStream | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [announcement, setAnnouncement] = useState('')
  const [manualAddress, setManualAddress] = useState('')
  const [manualError, setManualError] = useState<string | null>(null)

  useEffect(() => {
    let animFrame = 0
    let stopped = false

    function stop() {
      stopped = true
      cancelAnimationFrame(animFrame)
      streamRef.current?.getTracks().forEach(t => t.stop())
    }

    async function start() {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: 'environment' },
        })
        if (stopped) { stream.getTracks().forEach(t => t.stop()); return }
        streamRef.current = stream

        const video = videoRef.current
        if (!video) return
        video.srcObject = stream
        await video.play()

        if (!('BarcodeDetector' in window)) {
          setError('QR scanning requires a Chromium-based browser (Chrome 88+, Edge 88+).')
          return
        }

        const detector = new BarcodeDetector({ formats: ['qr_code'] })

        async function scan() {
          if (stopped || !video) return
          try {
            const codes = await detector.detect(video)
            for (const code of codes) {
              const val = code.rawValue.trim()
              if (takes.current(val)) {
                setAnnouncement('QR code recognized.')
                stop()
                onScan(val)
                return
              }
            }
          } catch { /* transient detection errors are expected */ }
          animFrame = requestAnimationFrame(scan)
        }

        animFrame = requestAnimationFrame(scan)
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err)
        setError(msg.includes('Permission') || msg.includes('NotAllowed')
          ? 'Camera access denied. Allow camera in browser settings.'
          : msg)
      }
    }

    start()
    return stop
  }, [onScan])

  function handleManualSubmit(e: React.FormEvent) {
    e.preventDefault()
    const val = manualAddress.trim()
    if (!takes.current(val)) {
      setManualError(`Enter a valid Stellar address (G... or C..., 56 characters)${also ? `, ${also.name}` : ''} or SEP-7 URI.`)
      return
    }
    setManualError(null)
    onScan(val)
  }

  return (
    <Sheet title="Scan a code" lead="A Stellar address, or a request to pay." onClose={onClose}>
      <p className="sr-only" aria-live="polite" aria-atomic="true">{announcement}</p>
      <div className="relative aspect-square overflow-hidden rounded-[22px] bg-ink">
        <video ref={videoRef} muted playsInline aria-label="What the camera sees" className="h-full w-full object-cover" />
        <div aria-hidden="true" className="pointer-events-none absolute inset-[16%] rounded-[22px] border-[3px] border-gold" />
      </div>
      {error && <p role="alert" className="veil-error">{error}</p>}

      {/* For anyone without a camera, or who cannot see to point one. */}
      <form className="veil-form__part" onSubmit={handleManualSubmit} noValidate>
        <div>
          <label htmlFor="qr-manual-address" className="veil-label">Or type or paste it</label>
          <input
            id="qr-manual-address"
            type="text"
            className="input-field mono"
            value={manualAddress}
            onChange={(e) => { setManualAddress(e.target.value); setManualError(null) }}
            placeholder="G… or C…"
            autoComplete="off"
            spellCheck={false}
            aria-describedby={manualError ? 'qr-manual-error' : undefined}
            aria-invalid={manualError ? true : undefined}
          />
          {manualError && <p id="qr-manual-error" role="alert" className="veil-error mt-2">{manualError}</p>}
        </div>
        <button type="submit" className="btn-gold">Use this address</button>
      </form>
    </Sheet>
  )
}
