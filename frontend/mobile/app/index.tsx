import { useEffect, useRef } from "react";
import { useRouter } from "expo-router";
import AsyncStorage from "@react-native-async-storage/async-storage";

import { OpeningGround } from "../components/OpeningGround";
import { getPendingClaimResumeRoute } from "../lib/claimFlow";
import { noteBusy } from "../lib/whatsNew";
import { getWalletAddress, getSignerSecret, getPasskeyId } from "../lib/walletStore";
import { toTheWalletThereIs } from "../lib/whichWallet";

// Whether the intro has been seen is presentation state, not a secret, so it
// lives in AsyncStorage. The wallet address itself is read through walletStore,
// which keeps it in the Keychain/Keystore — reading it from AsyncStorage here
// would be a second source of truth that never sees a real wallet.
const SEEN_WELCOME_KEY = "veil_seen_welcome";

async function readEntryState(
  retries = 1,
): Promise<{ wallet: string | null; seenWelcome: string | null }> {
  let lastError: unknown;

  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      // A wallet only counts as usable when there's a SIGNER (keypair secret or
      // a registered passkey) — an address with neither is a stale preview stub
      // that can't sign, so we route such state back to onboarding.
      const [address, secret, passkeyId, seenWelcome] = await Promise.all([
        getWalletAddress(),
        getSignerSecret(),
        getPasskeyId(),
        AsyncStorage.getItem(SEEN_WELCOME_KEY),
      ]);
      const wallet = address && (secret || passkeyId) ? address : null;
      return { wallet, seenWelcome };
    } catch (error) {
      lastError = error;
    }
  }

  throw lastError;
}

/**
 * App entry. Reads the wallet state and goes to the dashboard (a wallet
 * exists) or to the welcome screen (no wallet yet). It lies under the opening
 * screen (components/BrandSplash.tsx) and shows the same mark in the same
 * place, so a slow read looks like the same picture held a little longer.
 */
export default function Index() {
  const router = useRouter();
  const navigated = useRef(false);

  useEffect(() => {
    (async () => {
      try {
        const pendingClaimRoute = await getPendingClaimResumeRoute().catch(() => null);
        // Somebody whose only wallet is for the other money opens on that one, and not on
        // Welcome as if there were none. A claim may be for a wallet that is yet to be made.
        if (!pendingClaimRoute) await toTheWalletThereIs().catch(() => undefined);
        const entry = await readEntryState();
        if (navigated.current) return;
        navigated.current = true;
        if (pendingClaimRoute) {
          noteBusy();
          router.replace(pendingClaimRoute as never);
          return;
        }
        router.replace(entry.wallet ? "/dashboard" : "/welcome");
      } catch {
        if (navigated.current) return;
        navigated.current = true;
        router.replace("/welcome");
      }
    })();
  }, [router]);

  return <OpeningGround />;
}
