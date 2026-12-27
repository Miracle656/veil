/**
 * Moving every asset off a spending account in one transaction.
 *
 * The figures in the first group are the real ones from 2026-11-14: an account
 * holding 7.8776763 XLM and 31.07 USDC behind three subentries, on a random key
 * that died with an uninstall. The repair that existed then would have moved
 * 5.2776763 XLM, replaced the stored key, and left the USDC behind for good.
 */
import { Account, Keypair, LiquidityPoolAsset, Networks, type Operation, type Transaction } from '@stellar/stellar-sdk';

import {
  MoveRefusedError,
  fromStroops,
  holdsOtherAssets,
  planMove,
  submitMove,
  toStroops,
  type MoveAccount,
} from '../feePayerMove';
import { poolIdOf } from '../../shared/lib/pools/list';

const USDC_ISSUER = 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN';
const usdc = (balance: string, extra: Record<string, unknown> = {}) => ({
  asset_type: 'credit_alphanum4',
  asset_code: 'USDC',
  asset_issuer: USDC_ISSUER,
  balance,
  selling_liabilities: '0.0000000',
  is_authorized: true,
  ...extra,
});
const native = (balance: string) => ({ asset_type: 'native', balance });
/** A line for the pool of XLM and USDC, as Horizon gives it: never with a word on the two coins, and never "authorized". */
const pool = (balance: string) => ({
  asset_type: 'liquidity_pool_shares',
  liquidity_pool_id: poolIdOf({ code: 'XLM', issuer: null }, { code: 'USDC', issuer: USDC_ISSUER }),
  balance,
  is_authorized: false,
});

/** The stranded account as Horizon reported it. */
const INCIDENT: MoveAccount = {
  balances: [usdc('31.0700000'), native('7.8776763')],
  subentry_count: 3,
  num_sponsoring: 0,
  num_sponsored: 0,
};
/** What the existing arithmetic says may leave: balance − (1 + 3 × 0.5 + 0.1). */
const INCIDENT_MOVABLE = toStroops('5.2776763');

describe('amounts', () => {
  it('round-trips a Stellar amount through stroops without floating point', () => {
    expect(toStroops('31.0700000')).toBe(310_700_000n);
    expect(toStroops('0.0000001')).toBe(1n);
    expect(toStroops('7')).toBe(70_000_000n);
    expect(fromStroops(310_700_000n)).toBe('31.0700000');
    expect(fromStroops(1n)).toBe('0.0000001');
  });

  it('refuses something that is not an amount', () => {
    expect(() => toStroops('1e3')).toThrow();
    expect(() => toStroops('-1')).toThrow();
  });
});

describe('planMove — the account from the incident', () => {
  it('carries the USDC as well as the XLM, into an account that does not exist yet', () => {
    const plan = planMove({ from: INCIDENT, to: null, xlmStroops: INCIDENT_MOVABLE, hasDestinationKey: true });

    expect(plan).toEqual({
      ok: true,
      createsAccount: true,
      xlmStroops: INCIDENT_MOVABLE,
      assets: [{ code: 'USDC', issuer: USDC_ISSUER, amount: '31.0700000', needsTrustline: true, empty: false }],
      // One trustline closes on the old account, releasing one base reserve.
      freedStroops: 5_000_000n,
      emptyFreedStroops: 0n,
      poolLines: [],
    });
  });

  it('does not open a second trustline on an account that already trusts the asset', () => {
    const to: MoveAccount = { balances: [usdc('0.0000000'), native('3.0000000')], subentry_count: 1 };
    const plan = planMove({ from: INCIDENT, to, xlmStroops: INCIDENT_MOVABLE, hasDestinationKey: false });

    expect(plan).toMatchObject({ ok: true, createsAccount: false });
    expect(plan.ok && plan.assets[0]!.needsTrustline).toBe(false);
  });

  // 2026-12-10: an account with an empty USDC line was moved, the line stayed
  // on the old address, and the next four purchases were delivered there.
  // These are its figures: 1.2056120 XLM movable behind two subentries.
  const EMPTY_LINE: MoveAccount = { balances: [usdc('0.0000000'), native('3.3057020')], subentry_count: 2 };
  const EMPTY_LINE_MOVABLE = toStroops('1.2056120');

  it('carries an empty trustline across, so the new address can receive and the old one cannot', () => {
    const plan = planMove({ from: EMPTY_LINE, to: null, xlmStroops: EMPTY_LINE_MOVABLE, hasDestinationKey: true });
    expect(plan).toMatchObject({
      ok: true,
      assets: [{ code: 'USDC', empty: true, needsTrustline: true }],
      freedStroops: 0n,
      emptyFreedStroops: toStroops('0.5'),
    });
  });

  it('counts the reserve an empty line frees towards what the new account needs', () => {
    // 1.2 XLM alone cannot hold an account and a trustline (1.5). With the
    // 0.5 released by closing the old line, it can.
    const plan = planMove({ from: EMPTY_LINE, to: null, xlmStroops: EMPTY_LINE_MOVABLE, hasDestinationKey: true });
    expect(plan.ok).toBe(true);
  });

  it('still closes an empty line when it cannot open one on the new account', () => {
    const plan = planMove({ from: EMPTY_LINE, to: null, xlmStroops: EMPTY_LINE_MOVABLE, hasDestinationKey: false });
    expect(plan).toMatchObject({ ok: true, assets: [{ empty: true, needsTrustline: false }] });
  });

  it('leaves an empty line alone when closing it is not certain, and does not refuse the move', () => {
    for (const extra of [{ is_authorized: false }, { buying_liabilities: '1.0000000' }]) {
      const from: MoveAccount = { balances: [usdc('0.0000000', extra), native('7.8776763')], subentry_count: 3 };
      const plan = planMove({ from, to: null, xlmStroops: INCIDENT_MOVABLE, hasDestinationKey: true });
      expect(plan).toMatchObject({ ok: true, assets: [], emptyFreedStroops: 0n });
    }
  });
});

describe('planMove — a pool that everything was taken out of', () => {
  // The line of a pool counts as two subentries, and USDC as one.
  const LEFT: MoveAccount = { balances: [usdc('31.0700000'), pool('0.0000000'), native('8.0000000')], subentry_count: 3 };
  const plan = (from: MoveAccount, xlm = '5.4') => planMove({ from, to: null, xlmStroops: toStroops(xlm), hasDestinationKey: true });

  it('has its line closed, and the 1 XLM it locks goes across', () => {
    const it = plan(LEFT);
    if (!it.ok) throw new Error(it.reason);
    expect(it.poolLines).toHaveLength(1);
    expect(it.emptyFreedStroops).toBe(toStroops('1'));
    expect(it.assets).toMatchObject([{ code: 'USDC', empty: false }]);
    // That XLM counts for what the new account needs: 0.6 alone could not hold an account and a trustline.
    expect(plan(LEFT, '0.6').ok).toBe(true);
    expect(plan(LEFT, '0.4').ok).toBe(false);
  });

  it('is still a reason to move nothing while anything is in it', () => {
    expect(plan({ ...LEFT, balances: [pool('0.0000001'), ...LEFT.balances.slice(0, 1), native('8.0000000')] })).toEqual({ ok: false, reason: 'pool-shares' });
  });

  it('counts towards what one transaction can carry', () => {
    const coins = (count: number) => Array.from({ length: count }, (_, i) => usdc('1.0000000', { asset_code: `C${i}` }));
    const pools = (count: number) => coins(count).map(({ asset_code }) => ({ ...pool('0.0000000'), liquidity_pool_id: poolIdOf({ code: 'XLM', issuer: null }, { code: asset_code, issuer: USDC_ISSUER }) }));
    const account = (lines: number) => ({ balances: [...coins(32), ...pools(lines), native('90.0000000')], subentry_count: 32 + 2 * lines });
    expect(plan(account(2), '40').ok).toBe(true);
    expect(plan(account(3), '40')).toEqual({ ok: false, reason: 'too-many-assets' });
  });
});

describe('planMove — it moves everything or nothing', () => {
  const base = { to: null, xlmStroops: INCIDENT_MOVABLE, hasDestinationKey: true } as const;

  it('refuses when the new account could not hold what arrives', () => {
    // 1.4 XLM cannot cover an account (1.0) and a trustline (0.5).
    expect(planMove({ ...base, from: INCIDENT, xlmStroops: toStroops('1.4') })).toEqual({
      ok: false,
      reason: 'destination-reserve',
      shortfallStroops: 1_000_000n,
      shortfallXlm: 1,
    });
  });

  it('refuses when an existing new account is too thin for another trustline', () => {
    const to: MoveAccount = { balances: [native('1.2000000')], subentry_count: 0 };
    expect(planMove({ from: INCIDENT, to, xlmStroops: 0n, hasDestinationKey: true })).toEqual({
      ok: false,
      reason: 'destination-reserve',
      shortfallStroops: 3_000_000n,
      shortfallXlm: 1,
    });
  });

  it('calculates shortfall and proves that topping up by exactly that amount passes planMove', () => {
    // Real scenario from incident: account held 2.66 XLM, 2.5 XLM locked, leaving 0.16 XLM free.
    const strandedAccount: MoveAccount = {
      balances: [usdc('0.0000000'), native('2.6600000')],
      subentry_count: 3,
    };
    const freeToMove = toStroops('0.1600000');
    const refusedPlan = planMove({
      from: strandedAccount,
      to: null,
      xlmStroops: freeToMove,
      hasDestinationKey: true,
    });

    expect(refusedPlan.ok).toBe(false);
    if (refusedPlan.ok) return;

    expect(refusedPlan.reason).toBe('destination-reserve');
    expect(refusedPlan.shortfallXlm).toBeDefined();
    expect(refusedPlan.shortfallXlm).toBe(1); // 1.0 needed - 0.16 have = 0.84 shortfall -> 1 XLM

    // Top up by exactly that amount:
    const topUpStroops = BigInt(refusedPlan.shortfallXlm!) * 10_000_000n;
    const passedPlan = planMove({
      from: strandedAccount,
      to: null,
      xlmStroops: freeToMove + topUpStroops,
      hasDestinationKey: true,
    });

    expect(passedPlan.ok).toBe(true);
  });

  it('refuses a trustline it cannot sign for', () => {
    expect(planMove({ ...base, from: INCIDENT, hasDestinationKey: false })).toEqual({
      ok: false,
      reason: 'no-destination-key',
    });
  });

  it('refuses an asset tied up in an open sell offer', () => {
    const from = { ...INCIDENT, balances: [usdc('31.0700000', { selling_liabilities: '5.0000000' }), native('7.8776763')] };
    expect(planMove({ ...base, from })).toEqual({ ok: false, reason: 'open-offers' });
  });

  it('refuses an asset the issuer has frozen', () => {
    const from = { ...INCIDENT, balances: [usdc('31.0700000', { is_authorized: false }), native('7.8776763')] };
    expect(planMove({ ...base, from })).toEqual({ ok: false, reason: 'frozen-asset' });
  });

  it('refuses liquidity pool shares, which a payment cannot carry', () => {
    const from = {
      ...INCIDENT,
      balances: [{ asset_type: 'liquidity_pool_shares', balance: '10.0000000' }, native('7.8776763')],
    };
    expect(planMove({ ...base, from })).toEqual({ ok: false, reason: 'pool-shares' });
  });

  it('refuses an account involved in sponsorship, where the reserve sums differ', () => {
    expect(planMove({ ...base, from: { ...INCIDENT, num_sponsored: 1 } })).toEqual({
      ok: false,
      reason: 'sponsorship',
    });
  });
});

describe('holdsOtherAssets', () => {
  it('is true only for a non-zero balance in something other than XLM', () => {
    expect(holdsOtherAssets(INCIDENT)).toBe(true);
    expect(holdsOtherAssets({ balances: [usdc('0.0000000'), native('7')] })).toBe(false);
    expect(holdsOtherAssets({ balances: [native('7')] })).toBe(false);
  });
});

// ── The transaction itself ───────────────────────────────────────────────────

const mockLoadAccount = jest.fn();
const mockSubmit = jest.fn();

jest.mock('@stellar/stellar-sdk', () => {
  const actual = jest.requireActual('@stellar/stellar-sdk');
  return {
    ...actual,
    Horizon: {
      ...actual.Horizon,
      Server: jest.fn(() => ({ loadAccount: mockLoadAccount, submitTransaction: mockSubmit })),
    },
  };
});

const FROM = Keypair.random();
const TO = Keypair.random();
const net = { horizonUrl: 'https://horizon.example', networkPassphrase: Networks.PUBLIC };

function horizonAccount(address: string, fields: MoveAccount) {
  return Object.assign(new Account(address, '100'), fields);
}
function notFound() {
  return Object.assign(new Error('Not Found'), { response: { status: 404 } });
}

describe('submitMove', () => {
  beforeEach(() => {
    mockLoadAccount.mockReset();
    mockSubmit.mockReset().mockResolvedValue({ hash: 'abc123' });
  });

  it('builds one transaction that moves the XLM, the USDC and the freed reserve', async () => {
    mockLoadAccount.mockImplementation(async (address: string) => {
      if (address === FROM.publicKey()) return horizonAccount(address, INCIDENT);
      throw notFound();
    });

    const hash = await submitMove({
      fromSecret: FROM.secret(),
      to: TO.publicKey(),
      toSecret: TO.secret(),
      xlmAmount: '5.2776763',
      net,
      fee: '100',
    });

    expect(hash).toBe('abc123');
    const tx = mockSubmit.mock.calls[0][0] as Transaction;
    expect(tx.source).toBe(FROM.publicKey());
    expect(tx.operations.map((op) => op.type)).toEqual([
      'createAccount',
      'changeTrust',
      'payment',
      'changeTrust',
      'payment',
    ]);

    const [create, openLine, payUsdc, closeLine, payFreed] = tx.operations as unknown as Array<
      Record<string, unknown> & { source?: string }
    >;
    expect(create).toMatchObject({ destination: TO.publicKey(), startingBalance: '5.2776763' });
    // The new account opens its own trustline, so the operation is sourced from it.
    expect(openLine!.source).toBe(TO.publicKey());
    expect(payUsdc).toMatchObject({ destination: TO.publicKey(), amount: '31.0700000' });
    expect((payUsdc!.asset as { code: string; issuer: string }).code).toBe('USDC');
    // The old account closes its trustline, so a later USDC payment bounces.
    expect(closeLine!.source).toBeUndefined();
    expect(closeLine).toMatchObject({ limit: '0.0000000' });
    expect(payFreed).toMatchObject({ destination: TO.publicKey(), amount: '0.5000000' });

    // Both keys sign: the old one for the payments, the new one for its trustline.
    expect(tx.signatures).toHaveLength(2);
  });

  it('closes an empty line first, then opens it on the new account', async () => {
    mockLoadAccount.mockImplementation(async (address: string) => {
      if (address === FROM.publicKey()) {
        return horizonAccount(address, {
          balances: [usdc('0.0000000'), native('3.3057020')],
          subentry_count: 2,
        });
      }
      throw notFound();
    });

    await submitMove({
      fromSecret: FROM.secret(),
      to: TO.publicKey(),
      toSecret: TO.secret(),
      xlmAmount: '1.2056120',
      net,
      fee: '100',
    });

    const tx = mockSubmit.mock.calls[0][0] as Transaction;
    expect(tx.operations.map((op) => op.type)).toEqual(['changeTrust', 'createAccount', 'changeTrust']);
    const [closeLine, create, openLine] = tx.operations as unknown as Array<
      Record<string, unknown> & { source?: string }
    >;
    expect(closeLine!.source).toBeUndefined();
    expect(closeLine).toMatchObject({ limit: '0.0000000' });
    // The movable XLM plus the 0.5 the closed line released.
    expect(create).toMatchObject({ destination: TO.publicKey(), startingBalance: '1.7056120' });
    expect(openLine!.source).toBe(TO.publicKey());
    expect(tx.signatures).toHaveLength(2);
  });

  it('closes the line of an emptied pool before the line of its coin, which the network keeps until then', async () => {
    for (const balance of ['31.0700000', '0.0000000']) {
      mockSubmit.mockClear();
      mockLoadAccount.mockImplementation(async (address: string) => {
        if (address === FROM.publicKey()) return horizonAccount(address, { balances: [usdc(balance), pool('0.0000000'), native('8.0000000')], subentry_count: 3 });
        throw notFound();
      });
      await submitMove({ fromSecret: FROM.secret(), to: TO.publicKey(), toSecret: TO.secret(), xlmAmount: '5.4000000', net, fee: '100' });
      const { operations } = mockSubmit.mock.calls[0][0] as Transaction;
      const closed = (operations as Operation.ChangeTrust[])
        .filter(({ type, limit }) => type === 'changeTrust' && Number(limit) === 0)
        .map(({ line }) => (line instanceof LiquidityPoolAsset ? 'the pool’s' : 'USDC'));
      expect(closed).toEqual(['the pool’s', 'USDC']);
      const across = operations.reduce((sum, op) => {
        if (op.type === 'createAccount') return sum + toStroops(op.startingBalance);
        return op.type === 'payment' && op.asset.isNative() ? sum + toStroops(op.amount) : sum;
      }, 0n);
      // What was free, and what the two lines locked: 1 XLM and 0.5.
      expect(fromStroops(across)).toBe('6.9000000');
    }
  });

  it('asks for more XLM when what is free is less than the fee, which the network looks for before any line closes', async () => {
    const coins = ['USDC', 'EURC', 'AQUA'].map((asset_code) => usdc('5.0000000', { asset_code }));
    const [a, b, c] = coins.map(({ asset_code, asset_issuer }) => ({ code: asset_code, issuer: asset_issuer }));
    const lines = [[a, b], [a, c], [b, c]].map(([one, other]) => ({ ...pool('0.0000000'), liquidity_pool_id: poolIdOf(one, other) }));
    // Three coins, and three empty lines of pools: they lock 5.5 XLM, and moving them takes 14 steps at 0.01 each.
    const move = (free: string) => {
      mockLoadAccount.mockImplementation(async (address: string) => {
        if (address === FROM.publicKey()) return horizonAccount(address, { balances: [...coins, ...lines, native(fromStroops(toStroops('5.5') + toStroops(free)))], subentry_count: 9 });
        throw notFound();
      });
      return submitMove({ fromSecret: FROM.secret(), to: TO.publicKey(), toSecret: TO.secret(), xlmAmount: '0', net, fee: '100000' });
    };
    await expect(move('0.1399999')).rejects.toEqual(new MoveRefusedError('too-little-for-fee', 1));
    expect(mockSubmit).not.toHaveBeenCalled();
    await move('0.1400000');
    expect((mockSubmit.mock.calls[0][0] as Transaction).operations).toHaveLength(14);
  });

  it('sends nothing and throws when the plan refuses', async () => {
    mockLoadAccount.mockImplementation(async (address: string) => {
      if (address === FROM.publicKey()) {
        return horizonAccount(address, {
          ...INCIDENT,
          balances: [usdc('31.0700000', { is_authorized: false }), native('7.8776763')],
        });
      }
      throw notFound();
    });

    await expect(
      submitMove({ fromSecret: FROM.secret(), to: TO.publicKey(), toSecret: TO.secret(), xlmAmount: '5.2776763', net, fee: '100' }),
    ).rejects.toEqual(new MoveRefusedError('frozen-asset'));
    expect(mockSubmit).not.toHaveBeenCalled();
  });

  it('does not read a failed lookup as "this account does not exist"', async () => {
    // Treating a timeout as a missing account would build a createAccount for
    // an account that exists, and the whole transaction would fail.
    mockLoadAccount.mockImplementation(async (address: string) => {
      if (address === FROM.publicKey()) return horizonAccount(address, INCIDENT);
      throw new Error('network timeout');
    });

    await expect(
      submitMove({ fromSecret: FROM.secret(), to: TO.publicKey(), toSecret: TO.secret(), xlmAmount: '5.2776763', net, fee: '100' }),
    ).rejects.toThrow('network timeout');
    expect(mockSubmit).not.toHaveBeenCalled();
  });

  it('ignores a destination secret that belongs to some other account', async () => {
    mockLoadAccount.mockImplementation(async (address: string) => {
      if (address === FROM.publicKey()) return horizonAccount(address, INCIDENT);
      throw notFound();
    });

    await expect(
      submitMove({
        fromSecret: FROM.secret(),
        to: TO.publicKey(),
        toSecret: Keypair.random().secret(),
        xlmAmount: '5.2776763',
        net,
        fee: '100',
      }),
    ).rejects.toEqual(new MoveRefusedError('no-destination-key'));
    expect(mockSubmit).not.toHaveBeenCalled();
  });
});
