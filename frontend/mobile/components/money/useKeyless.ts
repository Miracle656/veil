import { whereImPaid } from '../../services/read';
import { useRead } from '../../services/useRead';

/**
 * `none`: there is no spending account to pay from. Then either there is no wallet on
 * this phone, or, and this gives true, there is one and only the key of its spending
 * account is missing: signing in with the passkey brings that, and making another
 * wallet would not.
 */
export function useKeyless(none: boolean): boolean {
  const mine = useRead(none ? whereImPaid : null);
  return none && mine.is === 'ready' && mine.value.is === 'wallet';
}
