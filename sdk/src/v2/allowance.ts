import { Address, StrKey, nativeToScVal, xdr } from '@stellar/stellar-sdk';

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

/** The most recipients one allowance may list: the allowlist policy's own cap. */
export const MAX_ALLOWANCE_RECIPIENTS = 20;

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
    /**
     * Optional: the only addresses the key may pay, enforced by the recipient
     * allowlist policy (docs/adr/0009-recipient-allowlist.md). List base
     * addresses (G... or C...): a muxed recipient counts as its base address.
     */
    recipients?: {
        /** Contract address of the recipient allowlist policy. */
        policy: string;
        /** 1 to `MAX_ALLOWANCE_RECIPIENTS` addresses, none repeated. */
        addresses: string[];
    };
}): xdr.ScVal[] {
    if (opts.limit <= 0n) throw new Error('The limit must be more than zero.');
    if (!Number.isInteger(opts.periodLedgers) || opts.periodLedgers <= 0) {
        throw new Error('The period must be a whole number of ledgers, more than zero.');
    }
    const name = opts.name ?? 'allowance';
    if (name.length === 0 || name.length > 20) throw new Error('The name must be 1 to 20 characters.');
    const policies: { address: Address; params: xdr.ScVal }[] = [
        {
            address: Address.fromString(opts.policy),
            // SpendingLimitAccountParams: a struct, fields in sorted order.
            params: xdr.ScVal.scvMap([
                new xdr.ScMapEntry({ key: sym('period_ledgers'), val: nativeToScVal(opts.periodLedgers, { type: 'u32' }) }),
                new xdr.ScMapEntry({ key: sym('spending_limit'), val: nativeToScVal(opts.limit, { type: 'i128' }) }),
            ]),
        },
    ];
    if (opts.recipients) {
        if (opts.recipients.policy === opts.policy) {
            throw new Error('The recipient list and the spending limit are two different policy contracts.');
        }
        policies.push({
            address: Address.fromString(opts.recipients.policy),
            // RecipientAllowlistParams: a struct with one field.
            params: xdr.ScVal.scvMap([
                new xdr.ScMapEntry({
                    key: sym('recipients'),
                    val: xdr.ScVal.scvVec(recipientList(opts.recipients.addresses).map((a) => a.toScVal())),
                }),
            ]),
        });
    }
    // A Soroban map must arrive sorted by key, the way the network orders
    // addresses: by their XDR bytes.
    policies.sort((a, b) => Buffer.compare(a.address.toScAddress().toXDR(), b.address.toScAddress().toXDR()));
    return [
        xdr.ScVal.scvVec([sym('CallContract'), Address.fromString(opts.token).toScVal()]),
        xdr.ScVal.scvString(name),
        opts.validUntilLedger === undefined
            ? xdr.ScVal.scvVoid()
            : nativeToScVal(opts.validUntilLedger, { type: 'u32' }),
        xdr.ScVal.scvVec([signerToScVal(opts.signer)]),
        xdr.ScVal.scvMap(policies.map((p) => new xdr.ScMapEntry({ key: p.address.toScVal(), val: p.params }))),
    ];
}

/** One base address: a muxed address is refused, because the policy compares base addresses. */
function recipientAddress(recipient: string): Address {
    if (StrKey.isValidMed25519PublicKey(recipient)) {
        throw new Error(`List the base address (G...), not the muxed one: ${recipient}`);
    }
    return Address.fromString(recipient);
}

function recipientList(addresses: string[]): Address[] {
    if (addresses.length === 0 || addresses.length > MAX_ALLOWANCE_RECIPIENTS) {
        throw new Error(`List 1 to ${MAX_ALLOWANCE_RECIPIENTS} recipients.`);
    }
    const parsed = addresses.map(recipientAddress);
    const seen = new Set<string>();
    for (const a of parsed) {
        const key = a.toString();
        if (seen.has(key)) throw new Error(`${key} is listed twice.`);
        seen.add(key);
    }
    return parsed;
}

/**
 * Arguments for the recipient allowlist policy's `add_recipient` and
 * `remove_recipient`. The call must be authorized by the wallet's own two keys
 * (`signHybridAuthEntry`): an allowance key cannot change its own list.
 */
export function allowanceRecipientArgs(opts: {
    /** The address to add or remove (G... or C...). */
    recipient: string;
    /** Id of the allowance rule, as `add_context_rule` returned it. */
    ruleId: number;
    /** The wallet address (C...). */
    account: string;
}): xdr.ScVal[] {
    if (!Number.isInteger(opts.ruleId) || opts.ruleId <= 0) {
        throw new Error('An allowance rule id is a positive integer; 0 is the wallet\'s own rule.');
    }
    return [
        recipientAddress(opts.recipient).toScVal(),
        nativeToScVal(opts.ruleId, { type: 'u32' }),
        Address.fromString(opts.account).toScVal(),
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
