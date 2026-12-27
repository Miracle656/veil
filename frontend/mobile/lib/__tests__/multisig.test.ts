/**
 * Tests for the multisig proposal/approval rules.
 *
 * These cover the decisions the screen makes before it ever touches the chain:
 * amount conversion, who may approve, and — the crux of the flow — whether the
 * next approval is the one that executes the transfer. The RPC calls themselves
 * are thin wrappers over the Stellar SDK and are exercised against a real
 * contract, not here.
 */

const mockStorage = new Map<string, string>();

jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: {
    getItem: jest.fn(async (key: string) => mockStorage.get(key) ?? null),
    setItem: jest.fn(async (key: string, value: string) => {
      mockStorage.set(key, value);
    }),
    removeItem: jest.fn(async (key: string) => {
      mockStorage.delete(key);
    }),
  },
}));

import { Account, Address, Keypair, SorobanDataBuilder, nativeToScVal, rpc as SorobanRpc, xdr, type Operation, type Transaction } from '@stellar/stellar-sdk';

import {
  approvalBlocker,
  approveProposal,
  fetchMultisigDetails,
  formatStroopsAsXlm,
  hasApproved,
  isValidRecipient,
  MultisigError,
  parseXlmToStroops,
  proposalStatus,
  publicKeyFromSecret,
  remainingApprovals,
  STROOPS_PER_XLM,
  willExecuteOnApproval,
  type MultisigDetails,
  type Proposal,
} from '../multisig';

const OWNER_A = 'GA7QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJVSGZ';
const OWNER_B = 'GDQNY3PBOJOKYZSRMK2S7LHHGWZIUISD4QORETLMXEWXBI7KFZZMKTL3';
const OWNER_C = 'GAJXBGXV7VQGKPTOSFPVLDDMD7MTLKZDUBWMBBRJRVIMTP4XZ2ZAAGRP';
const OUTSIDER = 'GBRPYHIL2CI3FNQ4BXLFMNDLFJUNPU2HY3ZMFSHONUCEOASW7QC7OX2H';
const CONTRACT = 'CA3D5KRYM6CB7OWQ6TWYRR3Z4T7GNZLKERYNZGGA5SOAOPIFY6YQGAXE';

function multisig(overrides: Partial<MultisigDetails> = {}): MultisigDetails {
  return {
    contractId: CONTRACT,
    owners: [OWNER_A, OWNER_B, OWNER_C],
    threshold: 2,
    balance: 1_000n * STROOPS_PER_XLM,
    ...overrides,
  };
}

function proposal(overrides: Partial<Proposal> = {}): Proposal {
  return {
    id: 1,
    to: OUTSIDER,
    amount: 100n * STROOPS_PER_XLM,
    approvals: [],
    executed: false,
    ...overrides,
  };
}

describe('parseXlmToStroops', () => {
  it('converts whole and fractional amounts exactly', () => {
    expect(parseXlmToStroops('1')).toBe(10_000_000n);
    expect(parseXlmToStroops('12.5')).toBe(125_000_000n);
    expect(parseXlmToStroops('0.0000001')).toBe(1n);
    expect(parseXlmToStroops(' 250 ')).toBe(2_500_000_000n);
  });

  it('keeps precision that float arithmetic would lose', () => {
    // parseFloat('0.7') * 1e7 is 6999999.999999999 — one stroop short after
    // truncation, and wrong in the user's favour or against it at random.
    expect(parseXlmToStroops('0.7')).toBe(7_000_000n);
    expect(parseXlmToStroops('1234567.8912345')).toBe(12_345_678_912_345n);
  });

  it('rejects amounts that are not positive', () => {
    expect(() => parseXlmToStroops('0')).toThrow(MultisigError);
    expect(() => parseXlmToStroops('0.0')).toThrow('greater than zero');
    expect(() => parseXlmToStroops('-5')).toThrow(MultisigError);
  });

  it('rejects malformed input', () => {
    for (const input of ['', '   ', '.', 'abc', '1.2.3', '5 XLM', '1e7']) {
      expect(() => parseXlmToStroops(input)).toThrow(MultisigError);
    }
  });

  it('rejects amounts finer than a stroop', () => {
    expect(() => parseXlmToStroops('0.00000001')).toThrow('7 decimal places');
  });
});

describe('formatStroopsAsXlm', () => {
  it('round-trips with parseXlmToStroops', () => {
    for (const amount of ['1', '12.5', '0.0000001', '1234567.8912345']) {
      expect(formatStroopsAsXlm(parseXlmToStroops(amount))).toBe(amount);
    }
  });

  it('trims trailing zeros rather than padding every balance to seven places', () => {
    expect(formatStroopsAsXlm(0n)).toBe('0');
    expect(formatStroopsAsXlm(10_000_000n)).toBe('1');
    expect(formatStroopsAsXlm(10_500_000n)).toBe('1.05');
  });
});

describe('isValidRecipient', () => {
  it('accepts classic accounts and contracts', () => {
    expect(isValidRecipient(OWNER_A)).toBe(true);
    expect(isValidRecipient(CONTRACT)).toBe(true);
    expect(isValidRecipient(`  ${OWNER_A}  `)).toBe(true);
  });

  it('rejects anything else', () => {
    expect(isValidRecipient('')).toBe(false);
    expect(isValidRecipient('GNOTAREALADDRESS')).toBe(false);
    // A secret key is the dangerous near-miss: it is the right length and shape.
    expect(isValidRecipient(Keypair.random().secret())).toBe(false);
  });
});

describe('publicKeyFromSecret', () => {
  it('derives the address a secret controls', () => {
    const keypair = Keypair.random();
    expect(publicKeyFromSecret(keypair.secret())).toBe(keypair.publicKey());
    expect(publicKeyFromSecret(`  ${keypair.secret()}  `)).toBe(keypair.publicKey());
  });

  it('returns null while a field is still being typed into', () => {
    expect(publicKeyFromSecret('')).toBeNull();
    expect(publicKeyFromSecret('SBTLK')).toBeNull();
    expect(publicKeyFromSecret(OWNER_A)).toBeNull();
  });
});

describe('proposal state', () => {
  it('counts the approvals still outstanding', () => {
    expect(remainingApprovals(proposal(), 2)).toBe(2);
    expect(remainingApprovals(proposal({ approvals: [OWNER_A] }), 2)).toBe(1);
    expect(remainingApprovals(proposal({ approvals: [OWNER_A, OWNER_B] }), 2)).toBe(0);
    // A threshold lowered after the fact must not report a negative shortfall.
    expect(remainingApprovals(proposal({ approvals: [OWNER_A, OWNER_B] }), 1)).toBe(0);
  });

  it('reports where a proposal stands', () => {
    expect(proposalStatus(proposal(), 2)).toBe('pending');
    expect(proposalStatus(proposal({ approvals: [OWNER_A] }), 2)).toBe('pending');
    expect(proposalStatus(proposal({ approvals: [OWNER_A, OWNER_B] }), 2)).toBe('ready');
    expect(proposalStatus(proposal({ executed: true, approvals: [OWNER_A, OWNER_B] }), 2)).toBe(
      'executed'
    );
  });

  it('knows who has already approved', () => {
    const pending = proposal({ approvals: [OWNER_A] });
    expect(hasApproved(pending, OWNER_A)).toBe(true);
    expect(hasApproved(pending, OWNER_B)).toBe(false);
    expect(hasApproved(pending, null)).toBe(false);
  });
});

describe('willExecuteOnApproval', () => {
  it('is true only for the approval that reaches the threshold', () => {
    expect(willExecuteOnApproval(proposal(), 3)).toBe(false);
    expect(willExecuteOnApproval(proposal({ approvals: [OWNER_A] }), 3)).toBe(false);
    expect(willExecuteOnApproval(proposal({ approvals: [OWNER_A, OWNER_B] }), 3)).toBe(true);
  });

  it('is true for the first approval of a 1-of-N wallet', () => {
    expect(willExecuteOnApproval(proposal(), 1)).toBe(true);
  });

  it('is false once the transfer has been made', () => {
    expect(
      willExecuteOnApproval(proposal({ executed: true, approvals: [OWNER_A, OWNER_B] }), 2)
    ).toBe(false);
  });
});

describe('approvalBlocker', () => {
  it('lets an owner who has not yet approved go ahead', () => {
    expect(approvalBlocker(proposal(), multisig(), OWNER_A)).toBeNull();
    expect(approvalBlocker(proposal({ approvals: [OWNER_A] }), multisig(), OWNER_B)).toBeNull();
  });

  it('blocks an executed proposal', () => {
    const done = proposal({ executed: true, approvals: [OWNER_A, OWNER_B] });
    expect(approvalBlocker(done, multisig(), OWNER_C)).toMatch(/already been executed/);
  });

  it('blocks a signer who is not an owner', () => {
    expect(approvalBlocker(proposal(), multisig(), OUTSIDER)).toMatch(/not one of/);
  });

  it('blocks a second approval from the same owner', () => {
    const pending = proposal({ approvals: [OWNER_A] });
    expect(approvalBlocker(pending, multisig(), OWNER_A)).toMatch(/already approved/);
  });

  it('asks for a key when none has been entered', () => {
    expect(approvalBlocker(proposal(), multisig(), null)).toMatch(/Enter an owner secret key/);
  });

  it('blocks the deciding approval when the wallet cannot cover the transfer', () => {
    // The contract would transfer inside this same call and panic, costing a
    // fee for nothing. Catch it before submitting.
    const decisive = proposal({ approvals: [OWNER_A], amount: 500n * STROOPS_PER_XLM });
    const poor = multisig({ balance: 100n * STROOPS_PER_XLM });

    expect(approvalBlocker(decisive, poor, OWNER_B)).toMatch(/does not hold enough XLM/);
  });

  it('leaves the deciding approval to its owner when nobody knows what the wallet holds', () => {
    expect(approvalBlocker(proposal({ approvals: [OWNER_A] }), multisig({ balance: null }), OWNER_B)).toBeNull();
  });

  it('allows a non-deciding approval even when the balance is short', () => {
    // The transfer is not attempted yet, and funds can arrive before it is.
    const early = proposal({ amount: 500n * STROOPS_PER_XLM });
    const poor = multisig({ threshold: 3, balance: 100n * STROOPS_PER_XLM });

    expect(approvalBlocker(early, poor, OWNER_A)).toBeNull();
  });
});

describe('fetchMultisigDetails', () => {
  afterEach(() => jest.restoreAllMocks());

  it('gives the owners also when what the wallet holds could not be read, and then no sum', async () => {
    let answers = true;
    jest.spyOn(SorobanRpc.Server.prototype, 'simulateTransaction').mockImplementation(async (tx) => {
      const asked = ((tx as Transaction).operations[0] as Operation.InvokeHostFunction).func.invokeContract().functionName().toString();
      if (asked === 'balance' && !answers) throw new Error('Request failed with status code 429');
      const said = asked === 'get_owners' ? nativeToScVal([new Address(OWNER_A), new Address(OWNER_B)]) : asked === 'balance' ? nativeToScVal(500_000_000n, { type: 'i128' }) : nativeToScVal(2, { type: 'u32' });
      return SorobanRpc.parseRawSimulation({ id: '1', latestLedger: 1, events: [], transactionData: new SorobanDataBuilder().build().toXDR('base64'), minResourceFee: '1', results: [{ auth: [], xdr: said.toXDR('base64') }] } as never);
    });
    const there = { contractId: CONTRACT, owners: [OWNER_A, OWNER_B], threshold: 2 };
    expect(await fetchMultisigDetails(CONTRACT)).toEqual({ ...there, balance: 500_000_000n });
    answers = false;
    expect(await fetchMultisigDetails(CONTRACT)).toEqual({ ...there, balance: null });
  });
});

describe('what the page shows when the network does not take it', () => {
  const signer = Keypair.random();
  const rpc = SorobanRpc.Server.prototype;
  const simulated = (more: object) => jest.spyOn(rpc, 'simulateTransaction').mockResolvedValue(SorobanRpc.parseRawSimulation({ id: '1', latestLedger: 1, events: [], ...more } as never));
  const approve = () => approveProposal({ contractId: CONTRACT, proposalId: 1, signerSecret: signer.secret() });

  beforeEach(() => {
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    jest.spyOn(global, 'setTimeout').mockImplementation(((run: () => void) => void run()) as never);
    jest.spyOn(rpc, 'getAccount').mockImplementation(async (id: string) => new Account(id, '1'));
    simulated({ transactionData: new SorobanDataBuilder().setResourceFee(9).build().toXDR('base64'), minResourceFee: '9', results: [{ auth: [], xdr: xdr.ScVal.scvVoid().toXDR('base64') }] });
    jest.spyOn(rpc, 'sendTransaction').mockResolvedValue({ status: 'PENDING', hash: 'ab'.repeat(32) } as never);
  });
  afterEach(() => jest.restoreAllMocks());

  it.each([
    ['that is no shared wallet', () => simulated({ error: 'HostError: Error(Storage, MissingValue)' }), () => fetchMultisigDetails(CONTRACT), 'Veil could not read a shared wallet at this address just now. Look at the address, then try again.'],
    [
      'an account with too little XLM',
      () => jest.spyOn(rpc, 'sendTransaction').mockResolvedValue({ status: 'ERROR', errorResult: new xdr.TransactionResult({ feeCharged: xdr.Int64.fromString('0'), result: xdr.TransactionResultResult.txInsufficientBalance(), ext: new xdr.TransactionResultExt(0) }) } as never),
      approve,
      "This account doesn't have enough XLM to spare. Stellar keeps 1 XLM per account aside, and 0.5 more for each coin it can hold.",
    ],
    ['one that failed', () => jest.spyOn(rpc, 'getTransaction').mockResolvedValue({ status: 'FAILED' } as never), approve, 'It did not go through. Nothing moved, and only the network fee was taken. Try again in a moment.'],
    ['one that nobody has said the end of', () => jest.spyOn(rpc, 'getTransaction').mockResolvedValue({ status: 'NOT_FOUND' } as never), approve, 'Stellar has not confirmed this yet, so it may still go through. Look here again in a moment.'],
  ])('%s', async (_what, there, ask, words) => {
    there();
    await expect(ask()).rejects.toThrow(words);
  });

  it.each([
    ['no answer comes', () => Promise.reject(new TypeError('Network request failed'))],
    ['its number is used, which it may have done itself', async () => ({ status: 'ERROR', errorResult: new xdr.TransactionResult({ feeCharged: xdr.Int64.fromString('0'), result: xdr.TransactionResultResult.txBadSeq(), ext: new xdr.TransactionResultExt(0) }) })],
  ])('one that was sent is looked up when %s, and again when a look gets no answer', async (_when, answer) => {
    const sent = jest.spyOn(rpc, 'sendTransaction').mockImplementation(answer as never);
    const look = jest.spyOn(rpc, 'getTransaction').mockRejectedValueOnce(new TypeError('Network request failed')).mockResolvedValue({ status: 'SUCCESS' } as never);
    const hash = await approve();
    expect(hash).toBe(sent.mock.calls[0][0].hash().toString('hex'));
    expect(look.mock.calls).toEqual([[hash], [hash]]);
  });

  it('a look that never gets an answer ends, and it is looked up again', async () => {
    jest.spyOn(rpc, 'sendTransaction').mockResolvedValue({ status: 'PENDING' } as never);
    const look = jest.spyOn(rpc, 'getTransaction').mockReturnValueOnce(new Promise<never>(() => {})).mockResolvedValue({ status: 'SUCCESS' } as never);
    const hash = await approve();
    expect(look.mock.calls).toEqual([[hash], [hash]]);
  });
});
