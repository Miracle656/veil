import fs from 'fs'
import path from 'path'

import { DAPP_ALLOWLIST } from '@veil/dapps'
import { DAPP_LOGOS, dappLogo } from '@/lib/dappLogos'

const PUBLIC_DIR = path.join(__dirname, '..', '..', 'public')

describe('dApp logos', () => {
  it('names only entries that are on the shared list', () => {
    const ids = new Set(DAPP_ALLOWLIST.map((entry) => entry.id))
    expect(Object.keys(DAPP_LOGOS).filter((id) => !ids.has(id))).toEqual([])
  })

  it('has a logo for every entry on the shared list', () => {
    // A dApp added to mobile's dappAllowlist.ts needs a 128px PNG in
    // public/dapps and a line in lib/dappLogos.ts, or the web card shows a
    // letter where the logo should be.
    expect(DAPP_ALLOWLIST.filter((entry) => !dappLogo(entry.id)).map((entry) => entry.id)).toEqual([])
  })

  it('points every logo at a PNG that ships in public/', () => {
    const missing = Object.values(DAPP_LOGOS).filter((src) => {
      const file = path.join(PUBLIC_DIR, src)
      return !src.endsWith('.png') || !fs.existsSync(file)
    })
    expect(missing).toEqual([])
  })

  it('falls back to nothing for an unknown id, including inherited keys', () => {
    expect(dappLogo('not-a-dapp')).toBeNull()
    expect(dappLogo('constructor')).toBeNull()
    expect(dappLogo('toString')).toBeNull()
  })
})
