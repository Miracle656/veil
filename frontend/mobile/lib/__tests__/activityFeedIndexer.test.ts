/**
 * Indexer rows in the activity feed (#1376).
 *
 * The indexer sends each transfer's token `contractId` and a raw stroop
 * amount. The mapper used to ignore the contract, label every row XLM, spell
 * the amount `5.0000000`, and invent a swap leg for path payments. Horizon
 * spells the same payment `5` with the real asset, and `movementKey` joins
 * amount and asset — so the two rows for one payment could never dedupe.
 */

import { Asset, Networks } from '@stellar/stellar-sdk';

import {
  appendActivityFeed,
  hydrateActivityFeed,
  movementKey,
  subscribeActivityFeed,
  wraithTransferToTxRecord,
  type TxRecord,
  type WraithTransfer,
} from '../activityFeed';
import {
  EURC_MAINNET_ISSUER,
  USDC_MAINNET_ISSUER,
  USDC_TESTNET_ISSUER,
} from '../assets';
import { newsIn } from '../newPayments';

const USER = 'GUSERADDRESS';
const COUNTERPARTY = 'GCOUNTERPARTY';
const HASH = 'deadbeef';

function transfer(over: Partial<WraithTransfer> = {}): WraithTransfer {
  return {
    id: 7,
    eventType: 'transfer',
    fromAddress: COUNTERPARTY,
    toAddress: USER,
    amount: '50000000', // 5 tokens in stroops
    ledger: 123,
    ledgerClosedAt: '2026-12-22T00:00:00Z',
    txHash: HASH,
    contractId: new Asset('USDC', USDC_MAINNET_ISSUER).contractId(Networks.PUBLIC),
    ...over,
  };
}

/** The feed has no getter; subscribing hands back the current snapshot. */
function getActivityFeed(): TxRecord[] {
  let snapshot: TxRecord[] = [];
  const unsubscribe = subscribeActivityFeed((records) => {
    snapshot = records;
  });
  unsubscribe();
  return snapshot;
}

beforeEach(() => hydrateActivityFeed([]));

describe('asset label comes from the contract id, pinned by issuer', () => {
  it('labels a mainnet USDC indexer row USDC', () => {
    const record = wraithTransferToTxRecord(transfer(), USER, 'mainnet');
    expect(record.asset).toBe('USDC');
    expect(record.amount).toBe('5');
    expect(record.type).toBe('received');
  });

  it('labels a testnet USDC indexer row USDC via the testnet issuer', () => {
    const record = wraithTransferToTxRecord(
      transfer({
        contractId: new Asset('USDC', USDC_TESTNET_ISSUER).contractId(Networks.TESTNET),
      }),
      USER,
      'testnet',
    );
    expect(record.asset).toBe('USDC');
  });

  it('labels the native SAC XLM on either network', () => {
    for (const [network, passphrase] of [
      ['mainnet', Networks.PUBLIC],
      ['testnet', Networks.TESTNET],
    ] as const) {
      const record = wraithTransferToTxRecord(
        transfer({ contractId: Asset.native().contractId(passphrase) }),
        USER,
        network,
      );
      expect(record.asset).toBe('XLM');
    }
  });

  it('does not label an impostor USDC (same code, wrong issuer) as USDC or XLM', () => {
    const impostor = new Asset('USDC', EURC_MAINNET_ISSUER).contractId(Networks.PUBLIC);
    const record = wraithTransferToTxRecord(
      transfer({ contractId: impostor }),
      USER,
      'mainnet',
    );
    expect(record.asset).not.toBe('USDC');
    expect(record.asset).not.toBe('XLM');
    expect(record.asset).toContain('Unknown token');
    expect(record.contractId).toBe(impostor);
  });

  it('tells the phone of a coin that Veil knows, and of no other', () => {
    const told = (code: string, issuer: string) =>
      newsIn([wraithTransferToTxRecord(transfer({ contractId: new Asset(code, issuer).contractId(Networks.PUBLIC) }), USER, 'mainnet')], new Set(), 0).length;
    expect(told('USDC', USDC_MAINNET_ISSUER)).toBe(1);
    expect(told('USDC', EURC_MAINNET_ISSUER)).toBe(0);
  });

  it('does not label an unknown contract XLM, and keeps its contract id', () => {
    // The deployed testnet wallet factory — a real contract, not a token.
    const factory = 'CAUK4MWO3TTFM6PLURSH2GPK3AB747SZGABKTCVLKCU7W2MGKHKP35GA';
    const record = wraithTransferToTxRecord(
      transfer({ contractId: factory }),
      USER,
      'testnet',
    );
    expect(record.asset).not.toBe('XLM');
    expect(record.asset).toContain('Unknown token');
    expect(record.contractId).toBe(factory);
  });
});

describe('amount is spelled the way Horizon spells it', () => {
  it('trims trailing zeros and groups thousands like horizonActivity fmt', () => {
    expect(wraithTransferToTxRecord(transfer(), USER, 'mainnet').amount).toBe('5');
    expect(
      wraithTransferToTxRecord(transfer({ amount: '25000000000' }), USER, 'mainnet')
        .amount,
    ).toBe('2,500');
    expect(
      wraithTransferToTxRecord(transfer({ amount: '12345678' }), USER, 'mainnet')
        .amount,
    ).toBe('1.2346');
  });
});

describe('the same payment from Horizon and from the indexer', () => {
  // What loadHorizonActivity produces for this payment: fmt('5.0000000') is
  // '5', and the asset is the real code.
  const horizonRow: TxRecord = {
    id: 'op-4711',
    type: 'received',
    amount: '5',
    asset: 'USDC',
    counterparty: COUNTERPARTY,
    timestamp: 1_767_225_600,
    hash: HASH,
  };

  it('produces the same movementKey from both sources', () => {
    const indexerRow = wraithTransferToTxRecord(transfer(), USER, 'mainnet');
    expect(movementKey(indexerRow)).toBe(movementKey(horizonRow));
  });

  it('is listed once when merged', () => {
    hydrateActivityFeed([horizonRow], { merge: true });
    hydrateActivityFeed([wraithTransferToTxRecord(transfer(), USER, 'mainnet')], {
      merge: true,
    });
    expect(getActivityFeed()).toHaveLength(1);
  });

  it('is listed once when appended', () => {
    hydrateActivityFeed([horizonRow], { merge: true });
    appendActivityFeed([wraithTransferToTxRecord(transfer(), USER, 'mainnet')]);
    expect(getActivityFeed()).toHaveLength(1);
  });
});

describe('no invented swap figures', () => {
  it.each(['path_payment', 'path_payment_strict_send', 'path_payment_strict_receive'])(
    'shows a %s row without a second leg as a plain transfer',
    (eventType) => {
      const record = wraithTransferToTxRecord(
        transfer({ eventType, fromAddress: USER, toAddress: COUNTERPARTY }),
        USER,
        'mainnet',
      );
      expect(record.type).toBe('sent');
      expect(record.asset).toBe('USDC');
      expect(record.amount).toBe('5');
      expect(record.destAmount).toBeUndefined();
      expect(record.destAsset).toBeUndefined();
    },
  );
});
