/**
 * Multisig coordination — propose, approve, execute.
 *
 * The mobile counterpart to the web wallet's `/multisig` page, minus deployment
 * (a wallet is created once, from the desktop wizard) and plus the whole point
 * of this screen: an owner can raise a transfer, other owners can approve it,
 * and the approval that reaches the threshold executes it.
 *
 * Execution is not a separate step. `contracts/multisig-wallet` performs the
 * transfer inside the invocation that reaches the threshold, so the deciding
 * approval moves the money. The screen labels that approval accordingly rather
 * than offering an Execute button that the contract has no entry point for.
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import { RefreshControl, StyleSheet, View } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';

import { Block, Button, Field, Figure, Head, Hairline, Line, Note, Reading, Screen, short, Tag, TextLink, Words } from '../components/kit';
import {
  approvalBlocker,
  approveProposal,
  fetchMultisigDetails,
  fetchProposals,
  formatStroopsAsXlm,
  MULTISIG_CONTRACT_STORAGE_KEY,
  MultisigError,
  proposalStatus,
  proposeTransfer,
  publicKeyFromSecret,
  remainingApprovals,
  willExecuteOnApproval,
  type MultisigDetails,
  type Proposal,
} from '../lib/multisig';

import { say } from '../services/say';

/** AsyncStorage key holding this device's signer secret, mirroring the web wallet's. */
const SIGNER_SECRET_KEY = 'veil_signer_secret';

const STATUS_LABEL = {
  executed: 'Sent',
  ready: 'Enough have approved',
  pending: 'Waiting',
} as const;

function describe(error: unknown): string {
  return error instanceof MultisigError ? error.message : say(error);
}

export default function MultisigScreen() {
  const [contractId, setContractId] = useState<string | null>(null);
  const [contractDraft, setContractDraft] = useState('');
  const [loaded, setLoaded] = useState(false);

  const [details, setDetails] = useState<MultisigDetails | null>(null);
  const [proposals, setProposals] = useState<Proposal[]>([]);
  const [refreshing, setRefreshing] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [signerSecret, setSignerSecret] = useState('');

  const [to, setTo] = useState('');
  const [amount, setAmount] = useState('');
  const [proposing, setProposing] = useState(false);
  const [proposeError, setProposeError] = useState<string | null>(null);

  const [approvingId, setApprovingId] = useState<number | null>(null);
  const [approveErrors, setApproveErrors] = useState<Record<number, string>>({});
  const [notice, setNotice] = useState<string | null>(null);

  const signerAddress = useMemo(() => publicKeyFromSecret(signerSecret), [signerSecret]);

  // ── Stored wallet + device signer ────────────────────────────────────────────
  useEffect(() => {
    let cancelled = false;

    (async () => {
      const [stored, secret] = await Promise.all([
        AsyncStorage.getItem(MULTISIG_CONTRACT_STORAGE_KEY).catch(() => null),
        AsyncStorage.getItem(SIGNER_SECRET_KEY).catch(() => null),
      ]);
      if (cancelled) return;

      setContractId(stored);
      setContractDraft(stored ?? '');
      // Prefilled, not required: this device's key is the common case, but
      // approving on behalf of another owner means pasting a different one.
      if (secret) setSignerSecret(secret);
      setLoaded(true);
    })();

    return () => {
      cancelled = true;
    };
  }, []);

  const load = useCallback(async (id: string) => {
    setRefreshing(true);
    setLoadError(null);
    try {
      // Details first: the threshold is what every proposal's state is read
      // against, so a queue without it would be meaningless.
      const nextDetails = await fetchMultisigDetails(id);
      setDetails(nextDetails);
      setProposals(await fetchProposals(id));
    } catch (error) {
      setDetails(null);
      setProposals([]);
      setLoadError(describe(error));
    } finally {
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    if (contractId) void load(contractId);
  }, [contractId, load]);

  const connectWallet = useCallback(async () => {
    const id = contractDraft.trim();
    if (!id) return;
    await AsyncStorage.setItem(MULTISIG_CONTRACT_STORAGE_KEY, id).catch(() => undefined);
    setContractId(id);
  }, [contractDraft]);

  const disconnectWallet = useCallback(async () => {
    await AsyncStorage.removeItem(MULTISIG_CONTRACT_STORAGE_KEY).catch(() => undefined);
    setContractId(null);
    setDetails(null);
    setProposals([]);
    setLoadError(null);
  }, []);

  const handlePropose = useCallback(async () => {
    if (!contractId) return;
    setProposeError(null);
    setNotice(null);
    setProposing(true);
    try {
      await proposeTransfer({ contractId, proposerSecret: signerSecret, to, amountXlm: amount });
      setTo('');
      setAmount('');
      setNotice('It is proposed. The others have to approve it now.');
      await load(contractId);
    } catch (error) {
      setProposeError(describe(error));
    } finally {
      setProposing(false);
    }
  }, [amount, contractId, load, signerSecret, to]);

  const handleApprove = useCallback(
    async (proposal: Proposal) => {
      if (!contractId || !details) return;
      setApproveErrors((prev) => ({ ...prev, [proposal.id]: '' }));
      setNotice(null);
      setApprovingId(proposal.id);

      const decisive = willExecuteOnApproval(proposal, details.threshold);
      try {
        await approveProposal({ contractId, proposalId: proposal.id, signerSecret });
        setNotice(
          decisive
            ? `Number ${proposal.id} had enough approvals, and the money was sent.`
            : `You approved number ${proposal.id}.`
        );
        await load(contractId);
      } catch (error) {
        setApproveErrors((prev) => ({ ...prev, [proposal.id]: describe(error) }));
      } finally {
        setApprovingId(null);
      }
    },
    [contractId, details, load, signerSecret]
  );

  const head = <Head title="Several approve" right={<Tag />} />;
  if (!loaded) {
    return (
      <Screen head={head}>
        <Reading />
      </Screen>
    );
  }

  // Nothing is connected yet.
  if (!contractId) {
    return (
      <Screen
        testID="multisig-screen"
        keyboard
        head={head}
        footOn="sand"
        foot={<Button label="Open it" disabled={!contractDraft.trim()} onPress={() => void connectWallet()} testID="multisig-connect" />}
      >
        <Words style={styles.lead}>A wallet that belongs to several people: money leaves it only when enough of them have approved.</Words>
        <Block>
          <Words as="heading">Its address</Words>
          <Field label="Address of the shared wallet" value={contractDraft} onChange={setContractDraft} placeholder="It starts with C" mono input={{ autoCapitalize: 'characters' }} style={styles.gap} testID="multisig-address" />
          <Words as="detail" muted style={styles.gap}>
            Such a wallet is made on the website, at app.useveilapp.xyz. Here you propose and approve.
          </Words>
        </Block>
      </Screen>
    );
  }

  const mine = details && signerAddress ? details.owners.includes(signerAddress) : null;
  const canPropose = signerAddress !== null && to.trim().length > 0 && amount.trim().length > 0 && mine !== false;
  return (
    <Screen
      testID="multisig-screen"
      keyboard
      head={head}
      refresh={<RefreshControl refreshing={refreshing} onRefresh={() => void load(contractId)} />}
      footOn="sand"
      foot={
        <>
          {notice ? (
            <Note tone="good" style={styles.said}>
              {notice}
            </Note>
          ) : null}
          {proposeError ? (
            <Note tone="bad" style={styles.said}>
              {proposeError}
            </Note>
          ) : null}
          <Button label={proposing ? 'Sending' : 'Propose it'} busy={proposing} disabled={!canPropose} onPress={() => void handlePropose()} testID="multisig-propose" />
        </>
      }
    >
      <View style={styles.page}>
        <Line first name="Shared wallet" value={short(contractId)} mono />
        {loadError ? (
          <Note tone="bad" below={<TextLink label="Try again" onPress={() => void load(contractId)} />}>
            {loadError}
          </Note>
        ) : null}
        {!details && !loadError ? <Reading /> : null}
        {details ? (
          <>
            {details.balance === null ? (
              <Note tone="bad" below={<TextLink label="Try again" onPress={() => void load(contractId)} />}>
                What is in this wallet could not be read just now.
              </Note>
            ) : (
              <Figure size={64} unit="XLM">
                {formatStroopsAsXlm(details.balance)}
              </Figure>
            )}
            <Line first name="To send, there have to approve" value={`${details.threshold} of ${details.owners.length}`} />
            {details.owners.map((owner, i) => (
              <Line key={owner} name={owner === signerAddress ? 'You' : `Owner ${i + 1}`} value={short(owner)} mono />
            ))}
          </>
        ) : null}

        {details && proposals.length > 0 ? (
          <Words as="heading" style={styles.group}>
            Waiting and sent
          </Words>
        ) : null}
        {details
          ? proposals.map((proposal) => {
              const status = proposalStatus(proposal, details.threshold);
              const blocker = approvalBlocker(proposal, details, signerAddress);
              const last = willExecuteOnApproval(proposal, details.threshold);
              const left = remainingApprovals(proposal, details.threshold);
              const sum = `${formatStroopsAsXlm(proposal.amount)} XLM`;
              return (
                <View key={proposal.id} style={styles.proposal}>
                  <Line first name={`Number ${proposal.id}`} value={STATUS_LABEL[status]} />
                  <Line name={sum} value={short(proposal.to)} mono />
                  <Line name="Approved" value={`${proposal.approvals.length} of ${details.threshold}`} />
                  {status !== 'executed' ? (
                    <>
                      <Words as="detail" muted style={styles.gap}>
                        {blocker ?? (last ? `Yours is the last one. When you approve, ${sum} leaves at once.` : `After yours, ${left} more ${left === 1 ? 'has' : 'have'} to approve.`)}
                      </Words>
                      {approveErrors[proposal.id] ? <Note tone="bad">{approveErrors[proposal.id]}</Note> : null}
                      {blocker ? null : (
                        <Button
                          label={approvingId === proposal.id ? 'Sending' : last ? 'Approve and send' : 'Approve'}
                          outline
                          busy={approvingId === proposal.id}
                          disabled={approvingId !== null && approvingId !== proposal.id}
                          onPress={() => void handleApprove(proposal)}
                          style={styles.gap}
                        />
                      )}
                    </>
                  ) : null}
                  <Hairline style={styles.gap} />
                </View>
              );
            })
          : null}
      </View>
      <Block>
        <Words as="heading">Propose a payment</Words>
        <Field label="To which address" value={to} onChange={(next) => setTo(next.trim())} placeholder="To which address" mono input={{ autoCapitalize: 'characters' }} style={styles.gap} testID="multisig-to" />
        <Field label="How much" value={amount} onChange={setAmount} placeholder="How much" after={<Words as="label">XLM</Words>} input={{ keyboardType: 'decimal-pad' }} style={styles.gap} testID="multisig-amount" />
        <Field
          label="Secret key of an owner"
          value={signerSecret}
          onChange={(next) => setSignerSecret(next.trim())}
          placeholder="Secret key of an owner"
          mono
          trouble={signerSecret.length > 0 && !signerAddress ? 'This is not a secret key. It starts with S.' : mine === false ? 'This key is not one of the owners.' : null}
          input={{ secureTextEntry: true }}
          style={styles.gap}
          testID="multisig-key"
        />
        <Words as="detail" muted style={styles.gap}>
          Owners sign with their own key, not with a passkey. It stays on this page and is not kept.
        </Words>
        <TextLink label="Open another shared wallet" onPress={() => void disconnectWallet()} testID="multisig-other" />
      </Block>
    </Screen>
  );
}

const styles = StyleSheet.create({
  lead: { paddingHorizontal: 16, paddingTop: 2, paddingBottom: 14 },
  page: { paddingHorizontal: 16, paddingBottom: 16 },
  gap: { marginTop: 12 },
  group: { marginTop: 22 },
  said: { marginBottom: 12 },
  proposal: { marginTop: 6 },
});
