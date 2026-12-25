// Copied from frontend/wallet/hooks/useReads.ts by scripts/copy-shared.mjs. Change it there, then run the script.
import { useCallback, useRef, useState } from 'react'

/** Something read from the network: what it last gave, and why the latest try failed, if it did. */
export interface Read<T> {
  /** Undefined until it has been read once. */
  value?: T
  /** When `value` was read, in Unix milliseconds. */
  at?: number
  error?: unknown
}

/** Whether a thing has been neither read nor failed to be. */
export function isPending(read: Read<unknown> | undefined): boolean {
  return read === undefined || (read.value === undefined && read.error === undefined)
}

/**
 * Reads kept by name. One that fails keeps the value before it beside the
 * error, and an answer that arrives after a later one's is dropped.
 */
export function useReads<T>(initial: Record<string, Read<T>> = {}) {
  const [reads, setReads] = useState(initial)
  const asked = useRef(0)
  const shown = useRef<Record<string, number>>({})

  const load = useCallback(async (name: string, reading: Promise<T>): Promise<void> => {
    const turn = ++asked.current
    const show = (next: (before: Read<T> | undefined) => Read<T>) => {
      if ((shown.current[name] ?? 0) > turn) return
      shown.current[name] = turn
      setReads((all) => ({ ...all, [name]: next(all[name]) }))
    }
    try {
      const value = await reading
      show(() => ({ value, at: Date.now() }))
    } catch (error) {
      show((before) => ({ ...before, error }))
    }
  }, [])

  return [reads, load] as const
}
