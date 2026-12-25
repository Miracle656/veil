import { FALLBACK_ROUTE, resolveDeepLink } from '../lib/deepLinks';
import { isLocked } from '../lib/lockReturn';
import { setPendingRoute } from '../lib/pendingRoute';
import { noteBusy } from '../lib/whatsNew';

/** What expo-router takes as "there was no link". */
const NO_LINK = '';

/**
 * expo-router calls this for every inbound deep link before it builds any
 * navigation state — on a cold start (`initial: true`) and on a warm resume
 * (`initial: false`) alike. Returning a normalised in-app path here is what
 * makes both paths land on the same screen.
 *
 * It runs during launch, so it must never throw and must never block:
 * {@link resolveDeepLink} is pure, synchronous, and falls back to the home
 * route instead of raising.
 *
 * While the wallet is locked a link is set aside: the router is told of no link,
 * and hooks/useNotifications.ts goes there after the unlock. A link the app was
 * started with waits behind components/StartGate.tsx, which stands before the
 * router's first screen.
 */
export function redirectSystemPath({
  path,
  initial,
}: {
  path: string;
  initial: boolean;
}): string {
  try {
    const target = resolveDeepLink(path, { initial });
    if (target !== FALLBACK_ROUTE) noteBusy();
    if (!initial && isLocked()) {
      if (target !== FALLBACK_ROUTE) setPendingRoute(target);
      return NO_LINK;
    }
    return target;
  } catch {
    return FALLBACK_ROUTE;
  }
}
