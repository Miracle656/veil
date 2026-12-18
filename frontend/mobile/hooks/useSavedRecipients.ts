import { useCallback, useState } from 'react';
import { useFocusEffect } from 'expo-router';

import {
  deleteRecipient,
  listRecipients,
  loadSavedRecipients,
  saveRecipient,
  type RecipientKind,
  type SavedRecipient,
} from '../lib/savedRecipients';
import { getWalletAddress } from '../lib/walletStore';

/**
 * The active wallet's saved recipients of one kind. The wallet address is read
 * again on every focus, so after a wallet switch or reset the screen shows the
 * new wallet's list (usually empty), never the previous one.
 */
export function useSavedRecipients<K extends RecipientKind>(kind: K) {
  const [all, setAll] = useState<SavedRecipient[]>([]);

  useFocusEffect(
    useCallback(() => {
      let active = true;
      setAll([]);
      void getWalletAddress()
        .then((address) => (address ? loadSavedRecipients(address) : []))
        .then((list) => {
          if (active) setAll(list);
        })
        .catch(() => undefined);
      return () => {
        active = false;
      };
    }, [])
  );

  // Resolve the wallet at write time too, so a save can only ever land in the
  // list of the wallet that is active when the payment goes through.
  const save = useCallback(async (recipient: Extract<SavedRecipient, { kind: K }>) => {
    const address = await getWalletAddress();
    if (!address) return;
    setAll(await saveRecipient(address, recipient));
  }, []);

  const remove = useCallback(async (recipient: Extract<SavedRecipient, { kind: K }>) => {
    const address = await getWalletAddress();
    if (!address) return;
    setAll(await deleteRecipient(address, recipient));
  }, []);

  return { recipients: listRecipients(all, kind), save, remove };
}
