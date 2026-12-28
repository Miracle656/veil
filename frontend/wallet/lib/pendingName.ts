import { normalizeName, validateName } from './names'
import { walletSession } from './walletStorage'

/**
 * The name someone typed before the names page sent them to `/verify`
 * (#1079). `/verify` comes back with `router.replace`, which mounts the page
 * afresh, so without this they would return to an empty field.
 *
 * It lives in session storage under the network's namespace, so `returnTo`
 * stays a plain `/names`. It is read once: a value left by an abandoned trip
 * fills the field at most one more time. Kept out of `lib/names.ts`, which
 * stays free of storage and the Stellar SDK.
 */
const PENDING_NAME_KEY = 'veil_pending_name'

export function rememberPendingName(name: string): void {
  walletSession.setItem(PENDING_NAME_KEY, name)
}

/** The remembered name, cleared as it is read. Anything that is not a valid name is dropped. */
export function takePendingName(): string | null {
  const value = walletSession.getItem(PENDING_NAME_KEY)
  if (value === null) return null
  walletSession.removeItem(PENDING_NAME_KEY)
  const name = normalizeName(value)
  return name && validateName(value) === null ? name : null
}
