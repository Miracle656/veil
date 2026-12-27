import { Account, Asset, Keypair, LiquidityPoolAsset, type Operation, type Transaction } from '@stellar/stellar-sdk';

const mockHorizon = { loadAccount: jest.fn(), submitTransaction: jest.fn() };
jest.mock('@stellar/stellar-sdk', () => {
  const actual = jest.requireActual('@stellar/stellar-sdk');
  return { ...actual, Horizon: { ...actual.Horizon, Server: jest.fn(() => mockHorizon) } };
});
const mockSigner = Keypair.random();
jest.mock('../walletStore', () => ({ ...jest.requireActual('../walletStore'), getSignerSecret: async () => mockSigner.secret() }));

import {
  enableTrustline,
  enableUsdc,
  enableUsdy,
  removeTrustline,
  MissingTrustline,
  NonZeroBalanceError,
} from '../enableUsdc';
import {
  calculateSpendableAfterTrustline,
  TRUSTLINE_RESERVE_COST_XLM,
  TRUSTLINE_TX_FEE_BUFFER_XLM,
} from '../reserves';
import { USDY_MAINNET_ISSUER, getRegisteredAsset, isRegisteredIssuer } from '../assets';
import { getNetworkName } from '../network';
import { usdcIssuerFor } from '../receiveReadiness';
import { poolIdOf } from '../../shared/lib/pools/list';

describe('Asset Registry for USDY & USDC', () => {
  it('verifies USDY issuer against the registry (GAJMPX5NBOG6TQFPQGRABJEEB2YE7RFRLUKJDZAZGAD5GFX4J7TADAZ6)', () => {
    const usdy = getRegisteredAsset('USDY');
    expect(usdy).not.toBeNull();
    expect(usdy?.code).toBe('USDY');
    expect(usdy?.issuer).toBe(USDY_MAINNET_ISSUER);
    expect(usdy?.homeDomain).toBe('ondo.finance');
    expect(isRegisteredIssuer('USDY', USDY_MAINNET_ISSUER)).toBe(true);
    expect(isRegisteredIssuer('USDY', 'GFAKEISSUER1234567890123456789012345678901234567890123456')).toBe(false);
  });
});

describe('MissingTrustline & NonZeroBalanceError Error Classes', () => {
  it('formats MissingTrustline error with plain sentence stating 0.5 XLM reserve', () => {
    const err = new MissingTrustline('USDY');
    expect(err.name).toBe('MissingTrustline');
    expect(err.message).toBe(
      'You need to enable USDY to hold it. Adding a trustline requires 0.5 XLM of refundable reserve.',
    );

    const usdtErr = new MissingTrustline('USDT0');
    expect(usdtErr.message).toBe(
      'You need to enable USDT0 to hold it. Adding a trustline requires 0.5 XLM of refundable reserve.',
    );
  });

  it('formats NonZeroBalanceError with plain sentence refusing removal', () => {
    const err = new NonZeroBalanceError('10.5000000', 'USDY');
    expect(err.name).toBe('NonZeroBalanceError');
    expect(err.message).toBe(
      'Cannot remove USDY trustline: balance is 10.5000000 (must be 0 to remove and reclaim 0.5 XLM reserve).',
    );
  });
});

describe('calculateSpendableAfterTrustline', () => {
  it('requires the reserve plus fee headroom', () => {
    expect(calculateSpendableAfterTrustline(TRUSTLINE_RESERVE_COST_XLM, 1).canAfford).toBe(false);
    expect(calculateSpendableAfterTrustline(TRUSTLINE_RESERVE_COST_XLM + TRUSTLINE_TX_FEE_BUFFER_XLM, 1).canAfford).toBe(true);
  });

  it('computes 0.5 XLM reserve deduction and remaining spendable balance', () => {
    expect(TRUSTLINE_RESERVE_COST_XLM).toBe(0.5);
    const impact = calculateSpendableAfterTrustline('5.0000000', 1);
    expect(impact.reserveCost).toBe(0.5);
    expect(impact.currentSpendable).toBe(5.0);
    expect(impact.projectedSpendable).toBe(4.5);
    expect(impact.canAfford).toBe(true);
  });

  it('correctly flags insufficient balance when spendable XLM is below reserve cost', () => {
    const impact = calculateSpendableAfterTrustline('0.2000000', 1);
    expect(impact.reserveCost).toBe(0.5);
    expect(impact.currentSpendable).toBe(0.2);
    expect(impact.projectedSpendable).toBe(0);
    expect(impact.canAfford).toBe(false);
  });
});

describe('removeTrustline', () => {
  const USDC = { code: 'USDC', issuer: usdcIssuerFor(getNetworkName())! };
  const usdc = { asset_type: 'credit_alphanum4', asset_code: USDC.code, asset_issuer: USDC.issuer, balance: '0.0000000' };
  const pool = (balance: string) => ({ asset_type: 'liquidity_pool_shares', liquidity_pool_id: poolIdOf({ code: 'XLM', issuer: null }, USDC), balance });
  const removeFrom = async (...balances: object[]) => {
    mockHorizon.submitTransaction.mockReset().mockResolvedValue({ hash: 'abc123' });
    mockHorizon.loadAccount.mockResolvedValue(Object.assign(new Account(mockSigner.publicKey(), '7'), { balances: [...balances, { asset_type: 'native', balance: '9.0000000' }] }));
    const said = await removeTrustline('USDC');
    const { operations } = mockHorizon.submitTransaction.mock.calls[0][0] as Transaction;
    const closed = (operations as Operation.ChangeTrust[]).map(({ line, limit }) => [line instanceof LiquidityPoolAsset ? 'the pool’s' : (line as Asset).code, Number(limit)]);
    return { said, closed };
  };

  it('closes the coin’s line, and gives the XLM that is free again', async () => {
    expect(await removeFrom(usdc)).toEqual({ said: { hash: 'abc123', freedXlm: 0.5 }, closed: [['USDC', 0]] });
  });

  it('closes the empty line of a pool that uses the coin first, in the same transaction', async () => {
    expect(await removeFrom(usdc, pool('0.0000000'))).toEqual({ said: { hash: 'abc123', freedXlm: 1.5 }, closed: [['the pool’s', 0], ['USDC', 0]] });
  });

  it('leaves the line of a pool that something is in, so the network says no', async () => {
    expect((await removeFrom(usdc, pool('3.0000000'))).closed).toEqual([['USDC', 0]]);
  });
});
