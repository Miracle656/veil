import { useCallback, useEffect, useRef, useState } from 'react';
import { StyleSheet, TextInput, View } from 'react-native';
import { useLocalSearchParams, useRouter, type Href } from 'expo-router';

import { BLOCK_SIDE, Block, Button, Field, Head, Icon, Line, Note, Screen, useGround, useMeasures, Words } from '../components/kit';
import { copy, RealMoneyOnly, State } from '../components/naira/parts';
import { useBack } from '../components/naira/useBack';
import { useNetwork } from '../hooks/useNetwork';
import { FACE } from '../theme/type';
import { errorMessage } from '../lib/errorMessage';
import { ninFailureFor, isNinSpent, type NinFailure } from '../lib/ninFailure';
import {
  getCustomerRef,
  loadVerifyDetails,
  provisionCustomer,
  saveVerifyDetails,
  setNairaKycMismatch,
  setNairaVerified,
  submitKyc,
} from '../lib/onramp';

/**
 * Verify once — the one-time NIN check that stands in front of every naira flow.
 *
 * It is a route rather than a step inside Buy, because it belongs to neither
 * flow and blocks both. Airtime did not ask at all, so an unverified person
 * paying a bill met Linq's "customer … has not completed KYC" instead, which is
 * the worst possible place to learn that a rule exists. Buy asked inside itself,
 * which meant the same five fields would have had to be built again in Airtime.
 *
 * Callers pass where to go afterwards and a one-line description of what they
 * were doing, so the last screen can hand the person back to it by name instead
 * of dropping them somewhere and leaving them to find their way.
 *
 * Two screens of questions, deliberately: a name and contact details are
 * ordinary, and a national identification number is not. Putting the NIN on its
 * own screen is what makes room to say what it is for and that we do not keep
 * it — next to the field, where it is read, rather than in a policy nobody
 * opens.
 */

type Stage = 'who' | 'nin' | 'rejected' | 'done';

const NIN_LENGTH = 11;

/**
 * The routes that send anyone here, and so the only routes a `returnTo` may
 * name. Each of the six naira rails passes its own path as a literal —
 * airtime, betting, buy-ngn, cabletv, data, electricity — and nothing else in the
 * app links here, so nothing else is a place verification can have
 * interrupted. A list this small can be checked against the senders by eye,
 * which a rule about paths in general cannot.
 */
const VERIFY_RETURN_ROUTES: readonly string[] = [
  '/airtime',
  '/betting',
  '/buy-ngn',
  '/cabletv',
  '/data',
  '/electricity',
];

/**
 * The route to hand the user back to, or null when the param is not one.
 *
 * It arrives from a navigation param, which means it can be anything a deep
 * link put there. Returning `//host.example` or `https://…` to the navigator
 * would send them out of the app instead of back to their airtime purchase, so
 * anything that is not a plain in-app path is dropped — and, since the six
 * rails above are the only senders, anything that is not one of their paths
 * is dropped too, however in-app it looks. The caller falls back to its
 * default destination either way.
 *
 * An array is dropped whole rather than unwrapped: a repeated `returnTo`
 * param is how a deep link parks a second value behind a checked first one,
 * and no sender produces an array.
 */
export function inAppPath(raw: string | string[] | undefined): Href | null {
  if (Array.isArray(raw)) return null;
  const value = raw;
  if (!value || !value.startsWith('/')) return null;
  if (value.includes('//') || value.includes('\\') || value.includes(':')) return null;
  if (!VERIFY_RETURN_ROUTES.includes(value)) return null;
  return value as Href;
}

export default function VerifyScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<{ returnTo?: string; summary?: string; label?: string }>();
  const returnTo = inAppPath(params.returnTo) ?? ('/dashboard' as Href);
  const summary = params.summary ?? '';
  const label = params.label ?? 'where you were';

  const [stage, setStage] = useState<Stage>('who');
  const [busy, setBusy] = useState(false);
  /**
   * A NIN verifies once, ever, against one customer reference — and the
   * reference is derived from the wallet address, which differs per network.
   *
   * Buy refuses on testnet already. This screen did not, so a testnet session
   * could spend someone's single, permanent NIN registration on a reference
   * their mainnet wallet will never produce. The lockout that follows has no
   * self-service fix: on mainnet they get a new reference, Linq sees a NIN it
   * has already met, and only Linq can re-bind it. Refusing here costs nothing
   * and is the only version of this screen that cannot strand someone.
   */
  const { networkName } = useNetwork();
  const mainnetOnly = networkName !== 'mainnet';

  const [customerRef, setCustomerRef] = useState<string | null>(null);

  const [firstName, setFirstName] = useState('');
  const [lastName, setLastName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');

  // The NIN lives here and nowhere else: not in storage, not in a log, not in
  // any state that outlives this screen. It is personal data under the NDPA,
  // and it is cleared the moment the check comes back either way.
  const [nin, setNin] = useState('');
  const [rejection, setRejection] = useState<string | null>(null);
  /** Linq verifies this NIN, but against a reference that is not this one. */
  const [stranded, setStranded] = useState(false);
  /**
   * Which call failed. Provisioning runs before the NIN is sent, so a failure
   * there is not a NIN rejection and must not be reported as one: the number
   * was never checked, nothing was spent, and "check your 11 digits" is advice
   * about a step that did not happen.
   */
  const [failedPhase, setFailedPhase] = useState<'provision' | 'kyc'>('kyc');
  /** What the provider's code says this failure was, when it sent one. */
  const [failure, setFailure] = useState<NinFailure | null>(null);

  const ninInput = useRef<TextInput>(null);

  useEffect(() => {
    let cancelled = false;
    getCustomerRef()
      .then((ref) => {
        if (!cancelled) setCustomerRef(ref);
      })
      .catch(() => undefined);

    // Come back with what they typed last time. A rejected NIN is the common
    // case, and retyping four fields to try again is how a fixable mistake
    // becomes an abandoned signup.
    loadVerifyDetails()
      .then((d) => {
        if (cancelled || !d) return;
        setFirstName(d.firstName);
        setLastName(d.lastName);
        setEmail(d.email);
        setPhone(d.phone);
      })
      .catch(() => undefined);

    return () => {
      cancelled = true;
    };
  }, []);

  const whoReady =
    firstName.trim() !== '' && lastName.trim() !== '' && email.trim() !== '' && phone.trim() !== '';

  const goToNin = useCallback(() => {
    void saveVerifyDetails({
      firstName: firstName.trim(),
      lastName: lastName.trim(),
      email: email.trim(),
      phone: phone.trim(),
    });
    setStage('nin');
    // The digit boxes are a display of one hidden field; focus it so the
    // keyboard is already up when the screen arrives.
    setTimeout(() => ninInput.current?.focus(), 120);
  }, [firstName, lastName, email, phone]);

  const verify = useCallback(async () => {
    if (!customerRef || nin.length !== NIN_LENGTH || mainnetOnly) return;
    setBusy(true);
    setRejection(null);
    setStranded(false);
    setFailure(null);
    setFailedPhase('provision');
    try {
      // Ask Linq what it already thinks of this reference before spending a
      // NIN attempt on it.
      //
      // Provisioning is idempotent — an existing customer comes back unchanged
      // with `created: false` — so this is a read of Linq's current view that
      // we were making anyway and discarding. Having it changes two outcomes:
      // someone whose reference support has just re-bound is finished here
      // without submitting anything, and someone whose NIN is bound elsewhere
      // is told so rather than guessed about. Verification attempts are
      // rate-limited on Linq's side, so not spending one to learn a fact we
      // can be told is the difference.
      const customer = await provisionCustomer({
        customerRef,
        firstName: firstName.trim(),
        lastName: lastName.trim(),
        email: email.trim(),
        phone: phone.trim(),
      });

      if (customer.verified) {
        setNin('');
        await setNairaVerified(true);
        // Whatever stranded them is over: Linq verifies this reference now.
        await setNairaKycMismatch(false);
        setStage('done');
        return;
      }

      // Past this line a failure is about the NIN itself.
      setFailedPhase('kyc');
      const result = await submitKyc(customerRef, nin);
      // Cleared whichever way it went. A rejected NIN is still a NIN.
      setNin('');
      if (result.verified) {
        await setNairaVerified(true);
        setStage('done');
      } else {
        setRejection(null);
        setStage('rejected');
      }
    } catch (err) {
      setNin('');
      const message = errorMessage(err);

      // "Already used" is not a rejection, and telling someone to check their
      // eleven digits when the digits are right is the worst answer available.
      //
      // Linq allows one verified customer per NIN, forever. So this is the
      // expected reply for someone who verified before and lost local state —
      // a reinstall, cleared storage, a network switch — and the one NIN that
      // would verify them is the one being refused. There is no self-service
      // way out of that, so treating it as failure strands them here.
      //
      // The reference is unchanged in that case, since it is seeded from the
      // wallet address and a recovered wallet reproduces it. So move on and let
      // Linq be the authority at order time: if the reference really is
      // unverified, order creation says so in its own words rather than this
      // screen guessing.
      //
      // This was in `buy-ngn` before verification moved to its own route, and
      // dropping it on the way is why that screen handled this better.
      // The code when there is one, the prose only when there is not. Linq
      // names this case `nin_already_used`; the regex below was the only test
      // before the code was carried through, and it reads a reworded message
      // as a plain rejection — which sends someone whose NIN is spent to a
      // screen about a spelling that is never checked.
      const code = (err as { code?: string })?.code;
      setFailure(ninFailureFor(code));
      const spent = code
        ? isNinSpent(code)
        : /already|duplicate|exists|in use|verified/i.test(message);

      if (spent) {
        // Both halves are now known, and together they are conclusive: Linq
        // says this reference is unverified (the check above) and says this
        // NIN is spent (this error). So the NIN is bound to some other
        // reference, and no amount of retrying here reaches it.
        //
        // This used to mark them verified and hope the reference was the right
        // one, which handed them a "done" screen and let order creation deliver
        // the bad news — and that is the loop, because order creation sends
        // them back here. Say it once, at the only point that can know.
        await setNairaKycMismatch(true);
        setStranded(true);
        setStage('rejected');
        return;
      }

      setRejection(message);
      setStage('rejected');
    } finally {
      setBusy(false);
    }
  }, [customerRef, nin, firstName, lastName, email, phone, mainnetOnly]);

  const finish = useCallback(() => {
    // `dismissTo`, not `replace`. The rail that pushed here is still on the
    // stack with the form half-filled: replacing would lay a second, empty
    // copy of it on top of this one, and the purchase they came to finish
    // would be gone — the exact loss this screen exists to prevent. When
    // `/verify` was entered cold there is nothing to dismiss, and expo-router
    // replaces the current screen with the target, which is the other thing
    // wanted.
    router.dismissTo(returnTo);
  }, [router, returnTo]);

  const toWho = useCallback(() => {
    setNin('');
    setStage('who');
  }, []);
  useBack((stage === 'nin' || stage === 'rejected') && !busy ? toWho : null);
  const typeAgain = () => {
    setStage('nin');
    setTimeout(() => ninInput.current?.focus(), 120);
  };

  if (mainnetOnly) {
    return (
      <RealMoneyOnly title="Identity check" shout="Do this with your real wallet" testID="verify-real-money">
        Your NIN can be checked once, ever, and it belongs to the wallet you check it from. On the test network it would be used up for a wallet that has no value.
      </RealMoneyOnly>
    );
  }

  if (stage === 'done') {
    return (
      <State
        title="Identity check"
        on="teal"
        testID="verify-done"
        shout="That is done, for good"
        words="You never do this again. Naira can move for you now."
        foot={<Button label={params.returnTo ? `Back to ${label}` : 'Go to Home'} onPress={finish} testID="verify-finish" />}
      >
        {summary ? <Line name="You were at" value={summary} /> : null}
      </State>
    );
  }

  if (stage === 'rejected' && stranded) {
    return (
      <State
        title="Identity check"
        onBack={toWho}
        testID="verify-stranded"
        shout="Your NIN is fine"
        words="It is verified already, for another reference, most likely one from an earlier wallet. A NIN can verify only one, so trying again here does not reach it."
        foot={<Button label="Back to Home" onPress={() => router.dismissTo('/dashboard' as Href)} testID="verify-home" />}
      >
        {customerRef ? <Line name="Your reference" value={customerRef} mono icon="copy" onPress={() => copy(customerRef, 'The reference is copied.')} testID="verify-reference" /> : null}
        <Words as="detail" muted>Send this reference to support. Once they have connected it, come back: this ends without asking for your NIN again.</Words>
      </State>
    );
  }

  if (stage === 'rejected') {
    const before = failedPhase === 'provision';
    return (
      <State
        title="Identity check"
        onBack={toWho}
        testID={before ? 'verify-details-refused' : 'verify-refused'}
        shout={before ? 'Your details were not taken' : (failure?.title ?? 'That NIN did not verify')}
        words={
          before
            ? 'This was before your NIN was sent, so it was not looked at and is not used up. Most often it is the email or the phone number. Write the phone with its country, like +2348030000000.'
            : (failure?.body ?? 'Compare the eleven digits with your NIN slip. Only the number is checked, so your name makes no difference here.')
        }
        foot={
          before ? (
            <Button label="Look at my details" onPress={toWho} testID="verify-edit" />
          ) : (
            <>
              <Button label="Type it again" onPress={typeAgain} testID="verify-again" />
              <Button outline label="Change my details" onPress={toWho} testID="verify-edit" />
            </>
          )
        }
      >
        {rejection ? <Note testID="verify-reason">{rejection}</Note> : null}
        <Words as="detail" muted>Nothing was kept, and your NIN is not used up.</Words>
      </State>
    );
  }

  if (stage === 'nin') {
    return (
      <Screen
        testID="verify-nin"
        keyboard
        head={<Head title="Identity check" onBack={busy ? undefined : toWho} />}
        footOn="sand"
        foot={
          <Button
            label={busy ? 'Checking' : nin.length === NIN_LENGTH ? 'Check it' : 'Type all eleven digits'}
            busy={busy}
            disabled={!busy && nin.length !== NIN_LENGTH}
            onPress={() => void verify()}
            testID="verify-check"
          />
        }
      >
        <Block on="sand" style={styles.block}>
          <Words as="heading">Your NIN</Words>
          <Words>The eleven digits on your NIN slip. Only the number is checked, not your name.</Words>
          <NinBoxes value={nin} onChange={setNin} inputRef={ninInput} />
          <Words as="detail" muted>You do not know it? Dial *346# from the phone number that belongs to it.</Words>
          <View>
            <Fact icon="name" title="What it is for">Payment rules in Nigeria ask who you are before naira can move.</Fact>
            <Fact icon="eyeOff" title="Veil does not keep it">It is checked once. Only the answer is kept.</Fact>
          </View>
        </Block>
      </Screen>
    );
  }

  return (
    <Screen
      testID="verify-who"
      keyboard
      head={<Head title="Identity check" />}
      footOn="sand"
      foot={<Button label={whoReady ? 'Go on' : 'Fill in all four'} disabled={!whoReady} onPress={goToNin} testID="verify-to-nin" />}
    >
      <Block on="sand" style={styles.block}>
        <Words as="heading">Who are you?</Words>
        <Words>Naira can only move to a person who was checked. You do this once.</Words>
        <Field label="First name" placeholder="First name" value={firstName} onChange={setFirstName} input={{ autoCapitalize: 'words', autoComplete: 'given-name' }} testID="verify-first" />
        <Field label="Last name" placeholder="Last name" value={lastName} onChange={setLastName} input={{ autoCapitalize: 'words', autoComplete: 'family-name' }} testID="verify-last" />
        <Field label="Email" placeholder="Email" value={email} onChange={setEmail} input={{ autoComplete: 'email', keyboardType: 'email-address' }} testID="verify-email" />
        <Words as="detail" muted>Receipts come here, and anything about a payment that is stuck. Use one you read.</Words>
        <Field label="Phone" placeholder="+234 803 512 4471" value={phone} onChange={setPhone} input={{ autoComplete: 'tel', keyboardType: 'phone-pad' }} testID="verify-phone" />
      </Block>
    </Screen>
  );
}

function Fact({ icon, title, children }: { icon: 'name' | 'eyeOff'; title: string; children: string }) {
  const { line } = useGround();
  return (
    <View style={[styles.fact, { borderTopColor: line }]} accessible>
      <Icon name={icon} />
      <View style={styles.grow}>
        <Words as="name">{title}</Words>
        <Words as="detail" muted>
          {children}
        </Words>
      </View>
    </View>
  );
}

/**
 * Eleven places over one field. One field keeps going back and pasting right; it lies
 * over the places and its own letters are clear, because Android does not give the
 * keyboard to one that cannot be seen at all.
 */
function NinBoxes({ value, onChange, inputRef }: { value: string; onChange: (digits: string) => void; inputRef: React.RefObject<TextInput | null> }) {
  const ground = useGround();
  const { width } = useMeasures();
  const size = Math.min(34, ((width - 2 * BLOCK_SIDE - 10 * 4) / NIN_LENGTH) * 1.1);
  return (
    <View style={styles.nin}>
      {Array.from({ length: NIN_LENGTH }, (_, i) => (
        <View key={i} importantForAccessibility="no-hide-descendants" style={[styles.digit, { borderBottomColor: i === value.length ? ground.text : ground.outline }]}>
          <Words style={{ fontFamily: FACE.anton, fontSize: size, lineHeight: size * 1.3 }} maxFontSizeMultiplier={1} align="center">
            {value[i] ?? ' '}
          </Words>
        </View>
      ))}
      <TextInput
        ref={inputRef}
        value={value}
        onChangeText={(t) => onChange(t.replace(/\D/g, '').slice(0, NIN_LENGTH))}
        keyboardType="number-pad"
        maxLength={NIN_LENGTH}
        accessibilityLabel="Your NIN, eleven digits"
        autoComplete="off"
        importantForAutofill="no"
        caretHidden
        selectionColor={ground.clear}
        testID="verify-digits"
        style={[StyleSheet.absoluteFill, { color: ground.clear }]}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  block: { gap: 12 },
  nin: { flexDirection: 'row', gap: 4, height: 64, alignItems: 'center', marginVertical: 4 },
  digit: { flex: 1, borderBottomWidth: 2, height: 52, justifyContent: 'center' },
  fact: { flexDirection: 'row', alignItems: 'center', gap: 14, paddingVertical: 12, borderTopWidth: 1 },
  grow: { flex: 1 },
});
