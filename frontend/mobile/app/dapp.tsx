/**
 * The in-app dApp browser shell.
 *
 * It loads exactly one thing: an origin from the allow-list in
 * `lib/dappAllowlist.ts`. There is no free-text address bar — the directory
 * (`app/dapps.tsx`) is the only way in, and it passes an allow-listed origin as
 * a route parameter.
 *
 * Security posture:
 *
 * - Only `https` is loaded. `http://` is refused even for an allow-listed host.
 * - Leaving the approved origin does not load in place. A different origin is
 *   offered to the system browser instead, and the grant never follows it.
 * - `window.open` is neutralised in the page, and a popup can never become a
 *   second in-app context that inherits the opener's permissions.
 * - The address bar always shows the origin that is actually loaded.
 * - A SEP-43 wallet provider is injected, and only into the approved origin's top
 *   frame. It exposes an address and signatures — never a key, a secret, or a
 *   credential id, because none of those ever enter the page or the message.
 * - Every signature request is shown to the user and approved there, on every
 *   call, even for an origin that already holds the signing grant. The grant
 *   means the site may ask; only the user's answer means it may sign.
 * - Every message is origin-checked again on the app side, per message, so a
 *   provider that a page somehow kept after navigating cannot answer for another.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { WebView } from 'react-native-webview';
import type { WebViewMessageEvent, WebViewNavigation } from 'react-native-webview';
import type { ShouldStartLoadRequest } from 'react-native-webview/lib/WebViewTypes';

import { DappApprovalModal } from '../components/DappApprovalModal';
import { Block, Button, Head, Icon, Reading, Screen, Shape, Sheet, Trouble, useGround, Words } from '../components/kit';
import { openExternalUrl } from '../lib/about';
import type { PermissionPrompt, PermissionRequest } from '../lib/dappBridge';
import { handleProviderMessage, type ProviderContext } from '../lib/dappProviderBridge';
import { dappProviderScript } from '../lib/dappProvider';
import { getDappForUrl } from '../lib/dappAllowlist';
import {
  chromeOrigin,
  decideNavigation,
  decidePopup,
  parseWindowOpenMessage,
  WINDOW_OPEN_BLOCKER_JS,
} from '../lib/dappNavigation';
import { getNetwork } from '../lib/network';
import { hydrateOriginPermissions, isOriginPermissionGranted } from '../lib/permissions';
import { hasAuthEntrySigner, readAskedCall, signAuthEntryPayload, signXdrPayload } from '../lib/walletConnect';
import { getWalletAddress } from '../lib/walletStore';

type PendingExternal = { origin: string; url: string };

/** One approval request waiting on the user, with the promise it answers. */
type QueuedPrompt = { request: PermissionRequest; resolve: (approved: boolean) => void };

export default function DappBrowserScreen() {
  const router = useRouter();
  const page = useGround();
  const params = useLocalSearchParams<{ origin?: string }>();
  const requested = typeof params.origin === 'string' ? params.origin : '';

  // The entry decides the approved origin. An unrecognised request is refused
  // outright rather than normalised into something loadable — this is the
  // allow-list gate V211 describes.
  const entry = useMemo(() => getDappForUrl(requested), [requested]);
  const approvedOrigin = entry?.origin ?? null;

  const webRef = useRef<WebView>(null);
  const [loadedUrl, setLoadedUrl] = useState<string | null>(null);
  const [pendingExternal, setPendingExternal] = useState<PendingExternal | null>(null);
  const [notice, setNotice] = useState<{ title: string; message: string } | null>(null);

  const shownOrigin = approvedOrigin ? chromeOrigin(approvedOrigin, loadedUrl) : '';

  // ── The provider ──────────────────────────────────────────────────────────

  // Grants are read from the live store in `lib/permissions.ts`, which starts
  // hydrating at import; asking again here costs nothing and covers the case
  // where this screen is the first thing the app ever opened.
  useEffect(() => {
    void hydrateOriginPermissions();
  }, []);

  // The injected script is generated once per approved origin. It carries that
  // origin inside it and declines to install anywhere else, so a document the
  // WebView lands on that is not the granted page gets no provider at all — on
  // top of the app-side check, which is the one that actually decides.
  const providerScript = useMemo(
    () => (approvedOrigin ? dappProviderScript(approvedOrigin) : ''),
    [approvedOrigin],
  );
  const injectedBeforeLoad = useMemo(
    () => `${WINDOW_OPEN_BLOCKER_JS}\n${providerScript}`,
    [providerScript],
  );

  const promptQueueRef = useRef<QueuedPrompt[]>([]);
  const [activePrompt, setActivePrompt] = useState<QueuedPrompt | null>(null);

  /**
   * Present the approval sheet and wait for the user.
   *
   * Requests are queued rather than overlapped: a second sheet replacing the one
   * the user is reading would hide a request they had not finished looking at.
   */
  const prompt = useCallback<PermissionPrompt>((request) => {
    return new Promise<boolean>((resolve) => {
      const wasEmpty = promptQueueRef.current.length === 0;
      promptQueueRef.current.push({ request, resolve });
      if (wasEmpty) setActivePrompt(promptQueueRef.current[0]);
    });
  }, []);

  const answerActivePrompt = useCallback(
    (approved: boolean) => {
      const [current, ...rest] = promptQueueRef.current;
      promptQueueRef.current = rest;
      if (!current) return;
      current.resolve(approved);
      setActivePrompt(rest[0] ?? null);
    },
    [],
  );

  /**
   * Decline everything still waiting on the user.
   *
   * Left unresolved, a `signTransaction` promise would hang in the page forever
   * and a later grant check could not tell the difference between "the user said
   * no" and "the user never asked". Navigating away and closing the screen are
   * both a no, so both answer the queue that way.
   */
  const declinePendingPrompts = useCallback(() => {
    const queued = promptQueueRef.current;
    promptQueueRef.current = [];
    for (const pending of queued) pending.resolve(false);
    setActivePrompt(null);
  }, []);

  // Leaving the screen — by back gesture, by the header, or by a route change —
  // ends every request the page had outstanding.
  useEffect(() => declinePendingPrompts, [declinePendingPrompts]);

  // A different approved origin is a different site: nothing it asks may inherit
  // a prompt the previous one left open.
  useEffect(() => {
    declinePendingPrompts();
  }, [approvedOrigin, declinePendingPrompts]);

  const providerContext = useCallback(
    (messageOrigin: string | null): ProviderContext => ({
      approvedOrigin: approvedOrigin ?? '',
      messageOrigin,
      dappName: entry?.name,
      prompt,
      isGranted: isOriginPermissionGranted,
      getAddress: getWalletAddress,
      readTransactionXdr: (xdr) => readAskedCall(xdr, false),
      signTransactionXdr: (xdr, digest) => signXdrPayload(xdr, { connected: false, digest }),
      signAuthEntryXdr: signAuthEntryPayload,
      hasSigner: hasAuthEntrySigner,
      network: () => {
        const network = getNetwork();
        return {
          name: network.name,
          displayName: network.displayName,
          networkPassphrase: network.networkPassphrase,
        };
      },
    }),
    [approvedOrigin, entry?.name, prompt],
  );

  const onShouldStartLoadWithRequest = useCallback(
    (request: ShouldStartLoadRequest): boolean => {
      if (!approvedOrigin) return false;
      const decision = decideNavigation(approvedOrigin, request.url);
      if (decision.action === 'allow') return true;
      if (decision.action === 'external') {
        // Never load it in place: the grant stays with the approved origin.
        setPendingExternal({ origin: decision.origin, url: request.url });
        return false;
      }
      setNotice({
        title: 'Veil stopped this',
        message:
          decision.reason === 'insecure'
            ? 'The app wanted to open a page without a private connection. Veil opens only private ones.'
            : 'The app wanted to open an address that Veil cannot open.',
      });
      return false;
    },
    [approvedOrigin],
  );

  const onNavigationStateChange = useCallback(
    (navState: WebViewNavigation) => {
      if (!approvedOrigin) return;
      // Only the approved origin may update the chrome; a blocked redirect left
      // the page where it was, so the bar must not describe the destination.
      if (decideNavigation(approvedOrigin, navState.url).action === 'allow') {
        setLoadedUrl(navState.url);
        return;
      }
      // A request from a document this page is no longer is not answerable, and
      // a sheet describing it would be a lie about what the user is looking at.
      declinePendingPrompts();
    },
    [approvedOrigin, declinePendingPrompts],
  );

  const onMessage = useCallback(
    async (event: WebViewMessageEvent) => {
      if (!approvedOrigin) return;
      const data = event.nativeEvent.data;

      const message = parseWindowOpenMessage(data);
      if (message) {
        const decision = decidePopup(approvedOrigin, message.url);
        if (decision.action === 'navigate') {
          // Fold a same-origin popup back into this view rather than opening a
          // second one that would share the opener's permissions.
          const target = message.url;
          webRef.current?.injectJavaScript(
            `window.location.href = ${JSON.stringify(target)}; true;`,
          );
          return;
        }
        if (decision.action === 'external') {
          setPendingExternal({ origin: decision.origin, url: message.url });
          return;
        }
        setNotice({
          title: 'Veil stopped a window',
          message: 'The app wanted to open a second window, and Veil does not allow that.',
        });
        return;
      }

      // The provider's own envelope. `nativeEvent.url` is the frame that posted
      // it, as the WebView reports it — passed through untouched so the bridge
      // can compare it against the approved origin rather than trusting this
      // screen to have normalised it the same way.
      const handled = await handleProviderMessage(data, providerContext(event.nativeEvent.url ?? null));
      if (handled.kind === 'ignored') return;

      // Answering is one function call with one JSON string; the bridge escapes
      // what could otherwise be evaluated as page code.
      webRef.current?.injectJavaScript(handled.javascript);
    },
    [approvedOrigin, providerContext],
  );

  const confirmExternal = useCallback(() => {
    const target = pendingExternal;
    setPendingExternal(null);
    if (target) void openExternalUrl(target.url);
  }, [pendingExternal]);

  // ── Refusal: not on the allow-list ────────────────────────────────────────
  if (!approvedOrigin) {
    return (
      <Screen testID="dapp-refused" head={<Head title="App" />} footOn="sand" foot={<Button label="See the apps on the list" onPress={() => router.replace('/dapps')} testID="dapp-to-list" />}>
        <Block on="sand" style={styles.refused}>
          <Words as="heading">Veil does not open this one</Words>
          <Words>Only apps on Veil’s own list open here. This address is not on it:</Words>
          <Words as="address" lines={3}>
            {requested || 'No address came with it'}
          </Words>
        </Block>
      </Screen>
    );
  }

  return (
    <Screen still testID="dapp-browser" head={<Head title={entry?.name ?? 'App'} />}>
      {/* Where one is, always, said by Veil and never by the page. */}
      <View style={styles.where} accessible accessibilityLabel={`You are on ${shownOrigin}. The connection is private.`} testID="dapp-origin-bar">
        <Icon name="link" size={18} weight={2} />
        <Words as="label" lines={1} style={styles.origin} testID="dapp-origin">
          {shownOrigin.replace(/^https:\/\//, '')}
        </Words>
      </View>

      <WebView
        ref={webRef}
        source={{ uri: approvedOrigin }}
        style={styles.webview}
        testID="dapp-webview"
        // All navigation decisions run through onShouldStartLoadWithRequest, so
        // the whitelist must not pre-empt it by handing URLs to the OS.
        originWhitelist={['*']}
        onShouldStartLoadWithRequest={onShouldStartLoadWithRequest}
        onNavigationStateChange={onNavigationStateChange}
        onMessage={onMessage}
        // The window-open blocker runs first and the provider second: both are
        // before the page's own scripts, which is the only way a dApp's wallet
        // discovery (`window.freighterApi`) finds anything at all. After-load
        // injection is the retry for a page that probed during a navigation.
        injectedJavaScriptBeforeContentLoaded={injectedBeforeLoad}
        injectedJavaScript={injectedBeforeLoad}
        // No second in-app window may be created from page JavaScript.
        setSupportMultipleWindows={false}
        javaScriptCanOpenWindowsAutomatically={false}
        // Keep the page from reaching the app through a URL scheme.
        allowsBackForwardNavigationGestures={false}
        startInLoadingState
        renderLoading={() => (
          <View style={[styles.over, { backgroundColor: page.bg }]}>
            <Reading>
              <Shape width="70%" height={30} />
              <Shape height={120} />
              <Shape />
              <Shape width="60%" />
            </Reading>
          </View>
        )}
        renderError={() => (
          <View style={[styles.over, { backgroundColor: page.bg }]}>
            <Trouble again={() => webRef.current?.reload()}>This page did not open. Check your connection.</Trouble>
          </View>
        )}
      />

      <Sheet visible={pendingExternal !== null} onClose={() => setPendingExternal(null)} title="Leave this app?">
        <Words style={styles.body}>{pendingExternal ? `This link leads to ${pendingExternal.origin}. It opens in your browser, and what you allowed ${shownOrigin} stays here.` : ''}</Words>
        <Button label="Open it in my browser" onPress={confirmExternal} testID="dapp-leave" />
        <Button label="Stay here" outline onPress={() => setPendingExternal(null)} style={styles.second} />
      </Sheet>
      <Sheet visible={notice !== null} onClose={() => setNotice(null)} title={notice?.title ?? ''}>
        <Words style={styles.body}>{notice?.message ?? ''}</Words>
        <Button label="Go on" onPress={() => setNotice(null)} />
      </Sheet>

      <DappApprovalModal
        request={activePrompt?.request ?? null}
        networkName={getNetwork().displayName}
        onDecision={answerActivePrompt}
      />
    </Screen>
  );
}

const styles = StyleSheet.create({
  refused: { gap: 12 },
  where: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 20, minHeight: 40 },
  origin: { flex: 1 },
  webview: { flex: 1, backgroundColor: 'transparent' },
  over: { ...StyleSheet.absoluteFillObject, paddingHorizontal: 16, paddingTop: 16 },
  body: { marginTop: 10, marginBottom: 20 },
  second: { marginTop: 10 },
});
