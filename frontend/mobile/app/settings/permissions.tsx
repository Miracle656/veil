/**
 * Connected dApps & permissions — what each site has been allowed, and the
 * ability to take it back.
 *
 * The counterpart to WalletConnect's session list, for origins rather than
 * negotiated sessions. Two grants are tracked separately per origin — seeing
 * your address and asking you to sign are different permissions, and revoking
 * one must not silently revoke the other.
 *
 * Every revoke here takes effect at once, in any page already open: the list
 * this screen renders is the same live store the dApp bridge consults on every
 * request, so there is no "reload the page to make it stick" step and no
 * separate cached copy that can disagree with what is shown.
 */

import { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { useRouter } from 'expo-router';

import { Button, Row, Sheet, SmallButton, TextLink, Words } from '../../components/kit';
import { Go, Group, Page, Text } from '../../components/settings/parts';
import { useOriginPermissions } from '../../hooks/useOriginPermissions';
import { formatGrantedAt, PERMISSION_SCOPES, type PermissionScope } from '../../lib/permissions';

type PendingRevoke =
  | { kind: 'origin'; origin: string; name?: string }
  | { kind: 'scope'; origin: string; name?: string; scope: PermissionScope }
  | { kind: 'all'; count: number };

/** What each permission lets a site do. */
const MAY: Record<PermissionScope, string> = {
  address_disclosure: 'It sees your address',
  transaction_signing: 'It may ask you to sign',
};

export default function OriginPermissionsScreen() {
  const router = useRouter();
  const { grants, isHydrated, revoke, revokeAll } = useOriginPermissions();
  const [pending, setPending] = useState<PendingRevoke | null>(null);

  const take = () => {
    const target = pending;
    setPending(null);
    if (!target) return;
    if (target.kind === 'all') void revokeAll();
    else void revoke(target.origin, target.kind === 'scope' ? target.scope : undefined);
  };
  const who = !pending || pending.kind === 'all' ? '' : (pending.name ?? pending.origin);

  return (
    <Page title="Apps with permission" testID="permissions-screen">
      <Text>What you have allowed each site. Take it back, and it has to ask again, also on a page that is open now.</Text>
      {!isHydrated ? null : grants.length === 0 ? (
        <Text muted style={styles.none}>
          No site has a permission. One that asks for your address or your signature shows up here.
        </Text>
      ) : (
        <>
          {grants.map((grant) => (
            <View key={grant.origin} style={styles.site}>
              <Words as="heading" lines={1}>
                {grant.name ?? grant.origin.replace(/^https:\/\//, '')}
              </Words>
              {/* The address is what was allowed, so it stands under the name. */}
              {grant.name ? (
                <Words as="detail" muted lines={1}>
                  {grant.origin}
                </Words>
              ) : null}
              {PERMISSION_SCOPES.flatMap((scope) => grant.grants.filter((held) => held.scope === scope)).map((held, i) => (
                <Row
                  key={held.scope}
                  first={i === 0}
                  name={MAY[held.scope]}
                  detail={`Since ${formatGrantedAt(held.grantedAt)}`}
                  right={<SmallButton label="Take back" outline spoken={`Take back: ${MAY[held.scope]}, ${grant.name ?? grant.origin}`} onPress={() => setPending({ kind: 'scope', origin: grant.origin, name: grant.name, scope: held.scope })} />}
                />
              ))}
              {grant.grants.length > 1 ? (
                <TextLink label="Take back both" onPress={() => setPending({ kind: 'origin', origin: grant.origin, name: grant.name })} />
              ) : null}
            </View>
          ))}
          {grants.length > 1 ? <Button label="Take back everything" outline onPress={() => setPending({ kind: 'all', count: grants.length })} style={styles.all} testID="permissions-all" /> : null}
        </>
      )}

      <Group>Find more</Group>
      <Go first name="Apps on Stellar" detail="Those Veil can open" onPress={() => router.push('/dapps')} testID="permissions-find" />

      <Sheet visible={pending !== null} onClose={() => setPending(null)} title={pending?.kind === 'all' ? 'Take back everything?' : 'Take it back?'}>
        <Words style={styles.body}>
          {pending?.kind === 'all' ? `All ${pending.count} sites have to ask you again.` : `${who} has to ask you again the next time.`}
        </Words>
        <Button label="Take it back" onPress={take} testID="permissions-take" />
        <Button label="Leave it" outline onPress={() => setPending(null)} style={styles.second} />
      </Sheet>
    </Page>
  );
}

const styles = StyleSheet.create({
  none: { marginTop: 10 },
  site: { marginTop: 18 },
  all: { marginTop: 20 },
  body: { marginTop: 10, marginBottom: 20 },
  second: { marginTop: 10 },
});
