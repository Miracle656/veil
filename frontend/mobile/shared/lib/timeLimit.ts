// Copied from frontend/wallet/lib/timeLimit.ts by scripts/copy-shared.mjs. Change it there, then run the script.
/** `work`'s answer, or null when there is none within `ms`, so one hung connection cannot keep a screen waiting. */
export async function within<T>(work: Promise<T>, ms: number): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), ms) })
  return Promise.race([work, late]).finally(() => clearTimeout(timer))
}
