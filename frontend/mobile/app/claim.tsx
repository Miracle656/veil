import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { Keypair } from '@stellar/stellar-sdk';
import { Buffer } from 'buffer';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { StyleSheet, View } from 'react-native';

import { ActionButton, Block, Button, Figure, Head, LedgerLink, Note, Reading, Screen, Shape, TextLink, useMeasures, Words } from '../components/kit';
import { useBack } from '../components/naira/useBack';
import { useWallet } from '../components/WalletProvider';
import { inLink } from '../lib/deepLinks';
import { keyInLink, networkInLink, noteProblem } from '../lib/moneyLinkRules';
import { setNetwork } from '../lib/network';
import { evaluatePrf, isExcludedCredentialExists, isNoCredentialProvider, NO_CREDENTIAL_PROVIDER_MESSAGE } from '../lib/passkey';
import { loginWithPasskey } from '../lib/passkeyLogin';
import { isPasskeyCancellation } from '../lib/passkeyOutcome';
import { createPasskeyWallet, FEE_PAYER_PRF_SALT, recreatePasskeyWallet, type PasskeyWalletResult } from '../lib/passkeyWallet';
import { getSdkItem, SDK_KEY_ID } from '../lib/sdkStorage';
import { walletOn } from '../lib/whichWallet';
import { hasUsableWallet } from '../lib/walletStore';
import type { Doing } from '../services/act';
import { figure, formatUnits } from '../services/send';
import { ready, spendingAccount, type VeilNetworkName } from '../services/read';
import { say } from '../services/say';
import { lookAtLink, takeLink, TAKEN_BACK, TAKEN_BY_ANOTHER, type LinkRef, type Look, type Took } from '../services/takeLink';
import { OnNetwork } from '../services/OnNetwork';
import { useDoing } from '../services/useDoing';
import { useRead } from '../services/useRead';

/** With so much a new account can hold what Home writes on it (lib/walletBreadcrumbs.ts): 1 XLM stays for the account and 1 for that, and 0.05 are the fees of taking it and of writing. */
const HOLDS_NOTES = 20_500_000n;

const firstOf = (param: string | string[] | undefined): string => (Array.isArray(param) ? param[0] : param)?.trim() ?? '';

/**
 * A money link, opened: what is in it, before anything is asked, and one button that
 * takes it. Somebody with no wallet makes one with the same press; the link itself pays
 * for that. The link's key is in memory only (lib/deepLinks.ts).
 */
export default function ClaimScreen() {
  const params = useLocalSearchParams<{ id?: string; network?: string; note?: string; n?: string; k?: string; wrong?: string }>();
  const name = firstOf(params.k);
  /** Once is enough: after that a person decides which money the app shows. */
  const went = useRef(false);
  const kept = inLink(name);
  const id = firstOf(params.id);
  const network = networkInLink(firstOf(params.n) || firstOf(params.network));
  if (params.wrong) return <NotRight mixed={params.wrong === 'other-network'} />;
  if (!kept) return <Only title="Part of the link is missing" says="Copy the whole link from the message and open it again." />;
  if (!network || !keyInLink(kept.secret)) return <NotRight />;
  const written = kept.note ?? firstOf(params.note);
  // A second link that comes while this page stands is another one.
  return (
    <OnNetwork waiting={<Looking />}>
      {(shown) => <Opened key={name} link={{ network, secret: kept.secret, balanceId: id || null }} shown={shown} note={written && !noteProblem(written) ? written : null} went={went} />}
    </OnNetwork>
  );
}

const NotRight = ({ mixed = false }: { /** Its code is of the other network than its page. */ mixed?: boolean }) => (
  <Only title="This link is not right" says={`${mixed ? 'It mixes up real money and test money.' : 'A part of it was changed on the way.'} Copy it from the message once more, or ask for it again.`} />
);

// ── Leaving ──────────────────────────────────────────────────────────────────────

function useLeave(): () => void {
  const router = useRouter();
  return useCallback(() => {
    if (router.canGoBack()) router.back();
    // Home, or Welcome for somebody without a wallet: the first screen knows.
    else router.replace('/');
  }, [router]);
}
const Top = ({ onBack }: { onBack: () => void }) => <Head title="Money for you" onBack={onBack} />;

/** One thing to say, and at most one thing to do. */
function Only({ title, says, action, onPress, on = 'sand', link, testID = 'claim-says' }: { title: string; says: string; action?: string; onPress?: () => void; on?: 'sand' | 'teal'; link?: string | null; testID?: string }) {
  const { small } = useMeasures();
  const leave = useLeave();
  return (
    <Screen testID="claim-screen" head={<Top onBack={leave} />} footOn={on} foot={<Button label={action ?? 'Close'} outline={!action} onPress={onPress ?? leave} testID="claim-action" />}>
      <Block on={on} style={styles.block}>
        <Words as="shout" live style={small ? styles.shoutSmall : styles.shout} testID={testID}>{title}</Words>
        <Words testID="claim-says-more">{says}</Words>
        {link ? <LedgerLink link={link} /> : null}
      </Block>
    </Screen>
  );
}

function Looking() {
  const { small } = useMeasures();
  const leave = useLeave();
  return (
    <Screen testID="claim-screen" head={<Top onBack={leave} />}>
      <Block on="sand">
        <Words as="heading">Looking into the link</Words>
        <Words style={styles.above}>Veil asks Stellar what is in it.</Words>
        <Reading testID="claim-loading">
          <Shape width="76%" height={small ? 84 : 120} />
          <Shape />
          <Shape width="80%" />
        </Reading>
      </Block>
    </Screen>
  );
}

// ── The link ─────────────────────────────────────────────────────────────────────

/** Whose phone this is. `keyless`: it has the wallet, and signing in brings the key of its spending account. */
type Person = { is: 'here'; account: string } | { is: 'keyless' } | { is: 'elsewhere' } | { is: 'new' };
async function whoIsHere(link: VeilNetworkName): Promise<Person> {
  const { name } = await ready();
  if (await walletOn(name)) {
    if (name !== link) return { is: 'elsewhere' };
    const account = await spendingAccount();
    return account ? { is: 'here', account } : { is: 'keyless' };
  }
  return { is: 'new' };
}

type Unfinished = Extract<PasskeyWalletResult, { status: 'unsupported' }>;
type Gone = Exclude<Look, { is: 'ready' }>;

const inWords = ({ coin, amount }: { coin: string; amount: bigint }) => `${figure(amount)} ${coin}`;

function Opened({ link, shown, note, went }: { link: LinkRef; shown: VeilNetworkName; note: string | null; went: RefObject<boolean> }) {
  const router = useRouter();
  const leave = useLeave();
  const { wallet } = useWallet();
  const { small } = useMeasures();
  const { doing, busy, told, clear } = useDoing<Doing<Took>>();
  /** Making the wallet, or finding it: before there is an account to take it into. */
  const [making, setMaking] = useState<'new' | 'mine' | null>(null);
  const [trouble, setTrouble] = useState<string | null>(null);
  const [unfinished, setUnfinished] = useState<Unfinished | null>(null);
  const [became, setBecame] = useState<Gone | null>(null);
  // The link is the same for as long as this stands: only what is read of it changes.
  const [ref] = useState(link);
  const read = useRead(
    useCallback(async () => {
      const person = await whoIsHere(ref.network);
      return { person, look: await lookAtLink(ref, person.is === 'here' ? person.account : null) };
    }, [ref]),
    { pause: busy || making !== null },
  );
  const { again } = read;
  const working = busy || making !== null;
  useBack(working ? () => undefined : leave);

  // No wallet for either money: the app goes to the money of the link by itself.
  const [mayGo] = useState(() => !went.current);
  const other = read.is === 'ready' && read.value.person.is === 'new' && shown !== ref.network;
  const alone = other && mayGo;
  const show = useCallback(() => {
    went.current = true;
    setNetwork(ref.network).catch((error: unknown) => setTrouble(say(error)));
  }, [ref, went]);
  useEffect(() => {
    if (alone) show();
  }, [alone, show]);

  // While nobody knows whether it went through, the ledger is asked who has it.
  const unknown = doing?.is === 'unknown' ? doing : null;
  const account = read.is === 'ready' && read.value.person.is === 'here' ? read.value.person.account : null;
  useEffect(() => {
    if (!unknown) return;
    let here = true;
    let timer: ReturnType<typeof setTimeout>;
    const ask = async () => {
      const me = account ?? (await spendingAccount().catch(() => null));
      const look = await lookAtLink(ref, me).catch(() => null);
      if (!here) return;
      if (look && look.is !== 'ready' && look.is !== 'nothing') setBecame(look);
      else if (look?.is === 'ready' && Date.now() / 1000 > (unknown.until ?? 0) + 15) {
        clear();
        again();
      } else timer = setTimeout(() => void ask(), 4_000);
    };
    void ask();
    return () => {
      here = false;
      clearTimeout(timer);
    };
  }, [unknown, account, ref, clear, again]);

  const started = useRef(false);
  const take = async (into: string, justMade = false) => {
    if (started.current) return;
    started.current = true;
    setTrouble(null);
    const ended = await takeLink(ref, { network: ref.network, account: into }, told, { justMade });
    started.current = false;
    // Refused: what is in it is read once more, because somebody may have been first.
    if (ended.is === 'refused') again();
  };
  /** The wallet is there now: its account takes the link in the same go. */
  const intoNew = async (fresh: boolean) => {
    const mine = await spendingAccount();
    setMaking(null);
    setUnfinished(null);
    if (mine) await take(mine, fresh);
    else again();
  };
  const run = async (what: 'new' | 'mine', work: () => Promise<void>) => {
    if (working) return;
    setMaking(what);
    setTrouble(null);
    try {
      await work();
    } catch (error) {
      if (isPasskeyCancellation(error)) setTrouble('Your passkey was not used, so nothing was taken. The money waits.');
      else if (isExcludedCredentialExists(error)) setTrouble('This phone has your passkey already. Press “I have a Veil wallet already”.');
      else if (isNoCredentialProvider(error)) setTrouble(NO_CREDENTIAL_PROVIDER_MESSAGE);
      else setTrouble(say(error));
    } finally {
      setMaking(null);
    }
  };
  const made = async (result: PasskeyWalletResult) => {
    if (result.status === 'created') await intoNew(true);
    else setUnfinished(result);
  };
  const makeAndTake = () =>
    run('new', async () => {
      // Looked up again at the button: a wallet that is there is never replaced.
      if (await hasUsableWallet()) return intoNew(false);
      if (await getSdkItem(SDK_KEY_ID)) return setTrouble('This phone has your passkey already. Press “I have a Veil wallet already”.');
      await made(await createPasskeyWallet(wallet));
    });
  const anotherPasskey = () =>
    run('new', async () => {
      const next = await recreatePasskeyWallet(wallet);
      if (next.ok) await made(next.result);
    });
  const askAgain = (of: Unfinished) =>
    run('new', async () => {
      const answer = of.keyId ? await evaluatePrf(of.keyId, FEE_PAYER_PRF_SALT) : null;
      if (answer?.outcome === 'ok' && answer.output) {
        await of.commit(Keypair.fromRawEd25519Seed(Buffer.from(answer.output.subarray(0, 32))));
        await intoNew(true);
      } else setUnfinished({ ...of, issue: !answer || answer.outcome === 'ok' ? 'unsupported' : answer.outcome });
    });
  const signIn = () =>
    run('mine', async () => {
      await loginWithPasskey();
      await intoNew(true);
    });

  if (doing?.is === 'sent') return <Taken took={doing.value} link={doing.link} />;
  if (became) return <Ended gone={became} sure />;
  if (unknown) return <Only title="It may be yours already" says="Stellar has not said yet. Veil keeps asking." link={unknown.link} testID="claim-unknown" />;
  if (!working && (read.is === 'reading' || (alone && !trouble))) return <Looking />;
  if (read.is === 'failed') return <Only title="Not read yet" says="Veil could not reach Stellar. The money is where it was." action="Try again" onPress={again} testID="claim-not-read" />;
  if (read.is !== 'ready') return <Looking />;

  const { look } = read.value;
  const person: Person = other ? { is: 'elsewhere' } : read.value.person;
  if (look.is !== 'ready') return <Ended gone={look} sure={read.value.person.is === 'here'} />;

  const real = ref.network === 'mainnet';
  const native = look.coin === 'XLM';
  // On the test network a new account is filled for nothing, so an older link works there too.
  const canStart = look.forNew || !real;
  const lends = look.lend > 0n;
  const foot =
    person.is === 'elsewhere' ? (
      <Button label={real ? 'Show real money' : 'Show test money'} onPress={show} testID="claim-switch-network" />
    ) : person.is === 'here' ? (
      <ActionButton label={look.own ? 'Take it back' : 'Take it'} words={{ sending: 'Taking it' }} doing={doing} onPress={() => void take(person.account)} testID="claim-take" />
    ) : person.is === 'keyless' ? (
      <Button label={making ? 'Waiting for your passkey' : 'Sign in and take it'} busy={making !== null} onPress={() => void signIn()} testID="claim-sign-in" />
    ) : busy ? (
      <ActionButton label="Take it" words={{ sending: 'Taking it' }} doing={doing} onPress={() => undefined} testID="claim-take" />
    ) : unfinished ? (
      unfinished.issue === 'unsupported' ? (
        <Button label={making ? 'Waiting for your passkey' : 'Use another passkey'} busy={making !== null} onPress={() => void anotherPasskey()} testID="claim-another-passkey" />
      ) : (
        <Button label={making ? 'Waiting for your passkey' : 'Try again'} busy={making !== null} onPress={() => void askAgain(unfinished)} testID="claim-ask-again" />
      )
    ) : (
      <>
        {canStart ? <Button label={making === 'new' ? 'Making your wallet' : 'Make a wallet and take it'} busy={making === 'new'} disabled={making === 'mine'} onPress={() => void makeAndTake()} testID="claim-make" /> : null}
        <Button outline={canStart} label={making === 'mine' ? 'Waiting for your passkey' : 'I have a Veil wallet already'} busy={making === 'mine'} disabled={making === 'new'} onPress={() => void signIn()} testID="claim-mine" />
      </>
    );
  const refused = trouble ?? (person.is === 'new' && doing?.is === 'refused' ? doing.message : null);

  return (
    <Screen
      testID="claim-screen"
      head={<Top onBack={working ? () => undefined : leave} />}
      footOn="sand"
      foot={
        <View style={styles.foot}>
          {refused ? <Note tone={trouble ? 'quiet' : 'bad'} testID="claim-trouble">{refused}</Note> : null}
          {foot}
        </View>
      }
    >
      <Block on="sand" style={styles.block}>
        <Words as="heading">{look.own ? 'This is your own link' : 'Somebody sent you'}</Words>
        <Figure size={small ? 84 : 120} unit={look.coin} testID="claim-amount">{figure(look.amount)}</Figure>
        {note ? (
          <View>
            <Words as="detail" muted>They wrote</Words>
            <Words testID="claim-note">{`“${note}”`}</Words>
          </View>
        ) : null}
        {look.own ? <Words>Nobody has taken it yet.</Words> : null}
        <Words testID="claim-kind">{real ? 'Real money, on Stellar.' : 'Test money. It has no value.'}</Words>
        {!native && look.beside > 0n ? <Words testID="claim-beside">{`${formatUnits(look.beside)} XLM comes with it, for fees. That is yours too.`}</Words> : null}
        {native && person.is === 'new' && look.forNew ? <Words testID="claim-stays">{`${look.amount < HOLDS_NOTES ? '1 XLM of it stays' : '2 XLM of it stay'} in your account for as long as it is open.`}</Words> : null}

        {person.is === 'elsewhere' ? (
          <Note testID="claim-other-money">{real ? 'This is real money, and your Veil shows test money now.' : 'This is test money, and your Veil shows real money now.'}</Note>
        ) : lends && person.is !== 'new' ? (
          <Note testID="claim-lends">{`This is an older link. Veil needs ${formatUnits(look.lend)} XLM of yours for a few seconds.`}</Note>
        ) : null}
        {person.is === 'here' && !look.own ? <Words as="detail" muted>It goes to your spending account.</Words> : null}
        {unfinished ? (
          <Note testID="claim-no-way-back">
            {unfinished.issue === 'unsupported' ? 'Your passkey provider cannot bring this key back. Choose Google Password Manager. The money waits.' : 'Your phone asks twice, and the second question had no answer. Try again and answer it. The money waits.'}
          </Note>
        ) : person.is !== 'new' ? null : canStart ? (
          <Words as="detail" muted testID="claim-how">You use your face, your finger or your phone’s PIN. No email, no phone number. It costs you nothing.</Words>
        ) : (
          <Note testID="claim-not-for-new">
            {lends
              ? 'This link is not ready for a new wallet. Ask whoever sent it to open Money links in Veil and press “Get it ready”.'
              : 'There is too little XLM in this link to open an account for you. Ask whoever sent it to make another. Somebody with a wallet can take it.'}
          </Note>
        )}
        {person.is === 'new' && !working ? <TextLink label="Sign in with an address or a backup" onPress={() => router.push('/login')} testID="claim-go-login" /> : null}
      </Block>
    </Screen>
  );
}

function Taken({ took, link }: { took: Took; link: string | null }) {
  const router = useRouter();
  const { small } = useMeasures();
  return (
    <Screen testID="claim-screen" head={<Head title="Money for you" onBack={() => router.replace('/')} />} footOn="teal" foot={<Button label="Open wallet" onPress={() => router.replace('/')} testID="claim-open-wallet" />}>
      <Block on="teal" style={styles.block}>
        <Words as="shout" live style={small ? styles.shoutSmall : styles.shout} testID="claim-taken">It is yours</Words>
        <Figure size={small ? 84 : 120} unit={took.coin} testID="claim-got">{figure(took.amount)}</Figure>
        <Words testID="claim-where">{`${inWords(took)} is in your wallet.${took.xlm > 0n ? ` So is the XLM that came with it, less the network fee.` : ''}`}</Words>
        <LedgerLink link={link} />
      </Block>
    </Screen>
  );
}

/** Why there is nothing to take. */
function Ended({ gone, sure }: { gone: Gone; /** The wallet that would have it is the one that was asked about. */ sure: boolean }) {
  const router = useRouter();
  if (gone.is === 'mine') return <Only on="teal" title="You have it already" says="The money came to your wallet with this link." action="Open wallet" onPress={() => router.replace('/')} testID="claim-mine-already" />;
  if (gone.is === 'taken') return <Only title={sure ? 'Somebody took it' : 'It was taken'} says={sure ? TAKEN_BY_ANOTHER : 'The link was opened before, and its money was taken.'} testID="claim-taken-first" />;
  if (gone.is === 'taken-back' && gone.byMe) return <Only on="teal" title="You took it back" says="The money is in your account." action="Open wallet" onPress={() => router.replace('/')} testID="claim-back-already" />;
  if (gone.is === 'taken-back') return <Only title="There is nothing in it now" says={TAKEN_BACK} testID="claim-taken-back" />;
  if (gone.is === 'time-over') return <Only title="Its time is over" says="The money goes back to whoever sent it. Ask them for another link." testID="claim-time-over" />;
  if (gone.is === 'other-coin') return <Only title="Veil does not know this coin" says="So it does not take it." testID="claim-other-coin" />;
  if (gone.is === 'closed-to-you') return <Only title="Your account cannot take USDC" says="The issuer has closed it for this account. The money waits." testID="claim-closed-to-you" />;
  return <Only title="There is no money in this link" says="It was taken, taken back, or never made. Ask whoever sent it." testID="claim-nothing" />;
}

const styles = StyleSheet.create({
  foot: { gap: 10 },
  block: { gap: 12 },
  above: { marginTop: 6 },
  shout: { fontSize: 50, lineHeight: 55 },
  shoutSmall: { fontSize: 38, lineHeight: 42 },
});
