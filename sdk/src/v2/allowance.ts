import { Address, nativeToScVal, xdr } from '@stellar/stellar-sdk';

import { authDigest, authPayload, signerToScVal, type ExternalSigner } from './encoding';
import { signaturePayload } from './signAuthEntry';

/**
 * Allowances: let one limited key spend up to a set amount of one token per
 * rolling period, without the owner's passkey prompt. See
 * docs/adr/0008-allowances.md.
 *
 * An allowance is a context rule on the wallet: scoped to one token contract,
 * signed by one key (the assistant's, a subscription's, a second device's),
 * and capped by OpenZeppelin's spending-limit policy. Only `transfer` on that
 * token passes. The wallet's own two keys are not limited by it, and they are
 * the only thing that can grant, change or remove it.
 *
 * What a limit is not: protection against the theft of the owner's own keys.
 * Whoever holds both of those signs under the wallet's main rule, where no
 * limit applies.
 */

/** About one day of ledgers at five seconds each. */
export const LEDGERS_PER_DAY = 17_280;

const sym = (s: string) => xdr.ScVal.scvSymbol(s);

/**
 * Arguments for the wallet's `add_context_rule`, granting an allowance. The
 * call itself must be authorized by the wallet's two keys
 * (`signHybridAuthEntry`).
 */
export function allowanceGrantArgs(opts: {
    /** Token contract (C...) the allowance is for. One rule, one token. */
    token: string;
    /** The limited key. For an Ed25519 key: `ed25519Signer(verifier, publicKey)`. */
    signer: ExternalSigner;
    /** Contract address of the spending-limit policy. */
    policy: string;
    /** Most the key may send per period, in the token's smallest unit. */
    limit: bigint;
    /** Length of the rolling period, in ledgers. */
    periodLedgers: number;
    /** Ledger after which the allowance stops working on its own. Omit for none. */
    validUntilLedger?: number;
    /** Shown in the wallet's rule list. At most 20 characters. */
    name?: string;
}): xdr.ScVal[] {
    if (opts.limit <= 0n) throw new Error('The limit must be more than zero.');
    if (!Number.isInteger(opts.periodLedgers) || opts.periodLedgers <= 0) {
        throw new Error('The period must be a whole number of ledgers, more than zero.');
    }
    const name = opts.name ?? 'allowance';
    if (name.length === 0 || name.length > 20) throw new Error('The name must be 1 to 20 characters.');
    return [
        xdr.ScVal.scvVec([sym('CallContract'), Address.fromString(opts.token).toScVal()]),
        xdr.ScVal.scvString(name),
        opts.validUntilLedger === undefined
            ? xdr.ScVal.scvVoid()
            : nativeToScVal(opts.validUntilLedger, { type: 'u32' }),
        xdr.ScVal.scvVec([signerToScVal(opts.signer)]),
        xdr.ScVal.scvMap([
            new xdr.ScMapEntry({
                key: Address.fromString(opts.policy).toScVal(),
                // SpendingLimitAccountParams: a struct, fields in sorted order.
                val: xdr.ScVal.scvMap([
                    new xdr.ScMapEntry({ key: sym('period_ledgers'), val: nativeToScVal(opts.periodLedgers, { type: 'u32' }) }),
                    new xdr.ScMapEntry({ key: sym('spending_limit'), val: nativeToScVal(opts.limit, { type: 'i128' }) }),
                ]),
            }),
        ]),
    ];
}

/**
 * Sign one authorization entry with the allowance key alone, under the
 * allowance rule. Only a root invocation with no sub-invocations is accepted:
 * an allowance covers a plain `transfer`, nothing nested.
 */
export async function signAllowanceAuthEntry(
    entry: xdr.SorobanAuthorizationEntry,
    opts: {
        networkPassphrase: string;
        /** The wallet address (C...). */
        account: string;
        signatureExpirationLedger: number;
        /** Id of the allowance rule, as `add_context_rule` returned it. */
        ruleId: number;
        signer: ExternalSigner;
        /** Signs the 32-byte digest; returns what the signer's verifier expects. */
        sign(digest: Uint8Array): Promise<Uint8Array> | Uint8Array;
    },
): Promise<xdr.SorobanAuthorizationEntry> {
    if (!Number.isInteger(opts.ruleId) || opts.ruleId <= 0) {
        throw new Error('An allowance rule id is a positive integer; 0 is the wallet\'s own rule.');
    }
    const signed = xdr.SorobanAuthorizationEntry.fromXDR(entry.toXDR());
    const credentials = signed.credentials();
    if (credentials.switch().value !== xdr.SorobanCredentialsType.sorobanCredentialsAddress().value) {
        throw new Error('Only address credentials can be signed by a wallet.');
    }
    if (signed.rootInvocation().subInvocations().length > 0) {
        throw new Error('An allowance signs a single transfer, not nested calls.');
    }
    const address = credentials.address();
    address.signatureExpirationLedger(opts.signatureExpirationLedger);
    const ruleIds = [opts.ruleId];
    const payload = signaturePayload(
        opts.networkPassphrase,
        address.nonce(),
        opts.signatureExpirationLedger,
        signed.rootInvocation(),
    );
    const sigData = await opts.sign(authDigest(opts.account, payload, ruleIds));
    address.signature(authPayload([{ signer: opts.signer, sigData }], ruleIds));
    return signed;
}
