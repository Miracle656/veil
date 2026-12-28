/**
 * A brake for calls that come too fast: `burst` go through at once, then
 * `perSecond` a second, counted for each key. Kept in this server instance's
 * memory, like the hourly limits (createWindowLimiter in lib/v2/relayPolicy.ts).
 */
export function createBucket(burst: number, perSecond: number, now: () => number = () => Date.now()) {
  const buckets = new Map<string, { left: number; at: number }>()
  const refilled = ({ left, at }: { left: number; at: number }, time: number) =>
    Math.min(burst, left + (Math.max(0, time - at) / 1000) * perSecond)
  return {
    /** Takes one from `key`'s bucket; false when it is empty. */
    take(key: string): boolean {
      const time = now()
      // A full bucket is the same as none, so only callers seen just now are kept.
      if (buckets.size >= 1_000) {
        for (const [name, bucket] of buckets) if (refilled(bucket, time) >= burst) buckets.delete(name)
      }
      const left = refilled(buckets.get(key) ?? { left: burst, at: time }, time)
      const ok = left >= 1
      buckets.set(key, { left: ok ? left - 1 : left, at: time })
      return ok
    },
  }
}

/**
 * One job at a time, in the order they came. A job that `yields` waits until
 * no other is waiting.
 */
export function createQueue() {
  const first: (() => Promise<void>)[] = []
  const last: (() => Promise<void>)[] = []
  let running = false
  const work = async () => {
    if (running) return
    running = true
    for (let job = first.shift() ?? last.shift(); job; job = first.shift() ?? last.shift()) await job()
    running = false
  }
  return {
    run<T>(job: () => Promise<T>, { yields = false } = {}): Promise<T> {
      return new Promise<T>((resolve, reject) => {
        const waiting = yields ? last : first
        waiting.push(() => job().then(resolve, reject))
        void work()
      })
    },
  }
}

/**
 * Answers shared by everyone who asks the same question: while it is being
 * asked, and for `keptMs` after it was first asked. A failure is not kept.
 */
export function createShared<T>(keptMs: number, now: () => number = () => Date.now()) {
  const answers = new Map<string, { until: number; answer: Promise<T> }>()
  return {
    /** The answer to `key`, if it was asked just now. */
    recent(key: string): Promise<T> | null {
      const kept = answers.get(key)
      return kept && now() < kept.until ? kept.answer : null
    },
    ask(key: string, question: () => Promise<T>): Promise<T> {
      const time = now()
      for (const [name, { until }] of answers) if (time >= until) answers.delete(name)
      const asked = { until: time + keptMs, answer: question() }
      answers.set(key, asked)
      void asked.answer.catch(() => {
        if (answers.get(key) === asked) answers.delete(key)
      })
      return asked.answer
    },
  }
}
