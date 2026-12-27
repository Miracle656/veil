/** Money links: the key, the numbers, and what each transaction does for each kind of person. */
import { Asset, Keypair, Networks, StrKey, type Operation, type Transaction } from '@stellar/stellar-sdk';

import * as rules from '../../lib/moneyLinkRules';
import * as links from '../lib/moneyLink';

const BASE = 5_000_000n;
const until = 1_800_000_000;
const passphrase = Networks.TESTNET;
const sender = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 7));
const taker = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 9));
const issuer = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 11)).publicKey();
const usdc = new Asset('USDC', issuer);
const sequence = '27707000000000001';
const link = links.linkKey(sender, 'testnet', sequence);

const xlm = (balance: string, selling = '0.0000000') => ({ asset_type: 'native', balance, buying_liabilities: '0.0000000', selling_liabilities: selling });
const coin = (balance: string, more = {}) => ({ asset_type: 'credit_alphanum4', asset_code: 'USDC', asset_issuer: issuer, balance, limit: '922337203685.4775807', buying_liabilities: '0.0000000', is_authorized: true, ...more });
const account = (key: Keypair, balances: links.LinkAccount['balances'], more: Partial<links.LinkAccount> = {}): links.LinkAccount => ({
  account_id: key.publicKey(), sequence: '5', subentry_count: balances.length - 1, balances, signers: [{ key: key.publicKey(), weight: 1 }], ...more,
});
const onLink = (balances: links.LinkAccount['balances'], more: Partial<links.LinkAccount> = {}) =>
  account(link, balances, { subentry_count: balances.length, signers: [{ key: sender.publicKey(), weight: 1 }, { key: link.publicKey(), weight: 1 }], ...more });
const five = () => onLink([coin('5.0000000'), xlm('3.5000000')]);

const steps = (tx: Transaction) => tx.operations.map((op) => ({ ...op, source: op.source === taker.publicKey() ? 'me' : op.source === sender.publicKey() ? 'sender' : 'link' }) as Operation & Record<string, any>);
const names = (tx: Transaction) => steps(tx).map(({ type, source }) => `${type} ${source}`);
const take = (args: Partial<Parameters<typeof links.takeTx>[0]>) => links.takeTx({ link: five(), taker: null, to: taker.publicKey(), base: BASE, feeEach: '100000', passphrase, until, ...args });
const thrown = (work: () => unknown) => {
  try { work(); } catch (error) { return error as links.CannotTake; }
  throw new Error('it did not throw');
};

describe('the key', () => {
  it('is the one of the test vector, for each kind of money', () => {
    expect(sender.publicKey()).toBe('GDVEU3DD4KOFECV66VIHWEZOYX4ZKR3WV27L464SIIPOU2IUI3JCZA57');
    expect(link.publicKey()).toBe('GDDAUTH33CVZJGWHRDHVQ76GBL5Y5HLFDP4PETDONFRCHRLTF65SABG2');
    expect(links.linkKey(sender, 'mainnet', sequence).publicKey()).toBe('GBBC7TML6X7BVPAFSAXAVNAYKSKAS5PAFJ5NPR6F7N4JCU6C5FKQEX2P');
  });
  it('is found again by the number on the account', () => {
    expect(links.markOf(sequence)).toBe('7ktb82ygjcx.useveilapp.xyz');
    expect(links.sequenceOf('7ktb82ygjcx.useveilapp.xyz')).toBe(sequence);
    expect(links.sequenceOf(links.markOf('9223372036854775807'))).toBe('9223372036854775807');
    for (const other of [undefined, '', 'useveilapp.xyz', 'a.useveilapp.xyz.evil.io', '7KTB.useveilapp.xyz']) expect(links.sequenceOf(other)).toBeNull();
  });
});

describe('making one', () => {
  const make = (args: Partial<Parameters<typeof links.makeTx>[0]> = {}) =>
    links.makeTx({ account: { account_id: sender.publicKey(), sequence: '27707000000000000' }, spending: sender, network: 'testnet', passphrase, asset: usdc, amount: 50_000_000n, forNew: true, fee: '100', until, ...args });

  it('opens the link’s account with 3.5 XLM and puts the USDC in, and the sender can take it back', () => {
    const { tx, link: made } = make();
    expect(made.publicKey()).toBe(link.publicKey());
    expect(steps(tx)).toMatchObject([
      { type: 'createAccount', destination: link.publicKey(), startingBalance: '3.5000000' },
      { type: 'changeTrust', source: 'link' },
      { type: 'payment', destination: link.publicKey(), amount: '5.0000000' },
      { type: 'setOptions', source: 'link', signer: { ed25519PublicKey: sender.publicKey(), weight: 1 }, homeDomain: '7ktb82ygjcx.useveilapp.xyz' },
    ]);
    expect(tx.operations).toHaveLength(rules.stepsToMake(false, true));
    expect(tx.sequence).toBe(sequence);
    expect(tx.signatures).toHaveLength(2);
  });
  it('puts XLM and 1.5 XLM beside it into one account', () => {
    const { tx } = make({ asset: Asset.native(), amount: 50_000_000n });
    expect(steps(tx)).toMatchObject([{ type: 'createAccount', startingBalance: '6.5000000' }, { type: 'setOptions' }]);
  });
  it('for somebody who has an account, the sender’s account keeps the link’s reserve and 0.6 XLM goes with it', () => {
    const { tx } = make({ forNew: false });
    expect(steps(tx)).toMatchObject([
      { type: 'beginSponsoringFutureReserves', sponsoredId: link.publicKey() },
      { type: 'createAccount', startingBalance: '0.6000000' },
      { type: 'changeTrust' }, { type: 'payment' }, { type: 'setOptions' },
      { type: 'endSponsoringFutureReserves', source: 'link' },
    ]);
    expect(tx.operations).toHaveLength(rules.stepsToMake(false, false));
    expect(rules.keptFor(false, false, BASE)).toBe(20_000_000n);
    expect(rules.keptFor(true, false, BASE)).toBe(15_000_000n);
    expect(rules.keptFor(false, true, BASE)).toBe(0n);
  });
  it('made twice it is the same link', () => expect(make().tx.hash().equals(make().tx.hash())).toBe(true));
});

describe('taking one', () => {
  it('opens the account of somebody new, with the coin on, and gives them all of it', () => {
    const tx = take({});
    expect(names(tx)).toEqual(['setOptions link', 'createAccount link', 'changeTrust me', 'payment link', 'changeTrust link', 'accountMerge link']);
    expect(steps(tx)).toMatchObject([
      { signer: { ed25519PublicKey: sender.publicKey(), weight: 0 } },
      { destination: taker.publicKey(), startingBalance: '1.5000000' }, {},
      { destination: taker.publicKey(), amount: '5.0000000' }, { limit: '0.0000000' }, { destination: taker.publicKey() },
    ]);
    expect(tx.source).toBe(link.publicKey());
    links.signLink(tx, link, taker);
    expect(tx.signatures).toHaveLength(2);
  });
  it('takes off every kind of signer that an account can have', () => {
    const from = five();
    const [hash, sent] = [StrKey.encodeSha256Hash(Buffer.alloc(32, 1)), StrKey.encodePreAuthTx(Buffer.alloc(32, 2))];
    const tx = take({ link: { ...from, subentry_count: from.subentry_count + 2, signers: [...[hash, sent].map((key) => ({ key, weight: 1 })), ...from.signers], balances: from.balances.map((one) => (one.asset_type === 'native' ? { ...one, balance: '4.5000000' } : one)) } });
    expect(steps(tx).slice(0, 3)).toMatchObject([
      { signer: { sha256Hash: Buffer.alloc(32, 1), weight: 0 } }, { signer: { preAuthTx: Buffer.alloc(32, 2), weight: 0 } }, { signer: { ed25519PublicKey: sender.publicKey(), weight: 0 } },
    ]);
  });
  it('XLM for somebody new needs the link’s key alone', () => {
    const tx = take({ link: onLink([xlm('6.5000000')]) });
    expect(names(tx)).toEqual(['setOptions link', 'createAccount link', 'accountMerge link']);
    expect(links.signLink(tx, link, taker).signatures).toHaveLength(1);
  });
  it('an account without the coin turns it on, and is lent the reserve only when it has none to spare', () => {
    expect(names(take({ taker: account(taker, [xlm('9.0000000')]) }))).toEqual(['setOptions link', 'changeTrust me', 'payment link', 'changeTrust link', 'accountMerge link']);
    const bare = take({ taker: account(taker, [xlm('1.2000000')]) });
    expect(names(bare)).toEqual(['setOptions link', 'payment link', 'changeTrust me', 'payment link', 'changeTrust link', 'accountMerge link']);
    expect(steps(bare)[1]).toMatchObject({ destination: taker.publicKey(), amount: '0.3000000' });
  });
  it('an account with the coin signs nothing, unless its limit is too low', () => {
    const tx = take({ taker: account(taker, [coin('1.0000000'), xlm('2.0000000')]) });
    expect(names(tx)).toEqual(['setOptions link', 'payment link', 'changeTrust link', 'accountMerge link']);
    expect(links.signLink(tx, link, taker).signatures).toHaveLength(1);
    expect(names(take({ taker: account(taker, [coin('1.0000000', { limit: '3.0000000' }), xlm('2.0000000')]) }))).toContain('changeTrust me');
  });
  it('the sender takes it back with their own key alone', () => {
    const tx = take({ taker: account(sender, [coin('1.0000000'), xlm('9.0000000')]), to: sender.publicKey() });
    expect(links.signLink(tx, null, sender).signatures).toHaveLength(1);
    expect(steps(tx).at(-1)).toMatchObject({ type: 'accountMerge', destination: sender.publicKey() });
  });
  it('says how much XLM is missing before anybody signs', () => {
    const little = { link: onLink([coin('5.0000000'), xlm('3.0000000')]) };
    expect(thrown(() => take(little))).toMatchObject({ code: 'too-little', short: 600_000n });
    expect(() => take({ ...little, taker: account(taker, [coin('0'), xlm('2.0000000')]) })).not.toThrow();
  });
  it('of a link whose reserve the sender keeps, 0.6 XLM is enough for an account and not for somebody new', () => {
    const kept = { link: onLink([coin('5.0000000'), xlm('0.6000000')], { num_sponsored: 4, signers: [{ key: sender.publicKey(), weight: 1, sponsor: sender.publicKey() }, { key: link.publicKey(), weight: 1 }] }) };
    expect(() => take({ ...kept, taker: account(taker, [xlm('1.0000000')]) })).not.toThrow();
    expect(thrown(() => take(kept))).toMatchObject({ code: 'too-little' });
  });
  it('stops at an account the issuer closed, and at a link with several coins', () => {
    expect(thrown(() => take({ taker: account(taker, [coin('0', { is_authorized: false }), xlm('5')]) })).code).toBe('closed-to-you');
    expect(links.contentOf(onLink([coin('5'), { ...coin('1'), asset_code: 'EURC' }, xlm('5')]))).toMatchObject({ coin: null, coins: 2 });
  });
});

describe('an older link', () => {
  const old = { id: '00000000da0d57da7d4850e7fc10d2a9d0ebc731f7afb40574c03395b17d49149b91f5be', asset: usdc, amount: 10_000_000n };
  const ready = account(link, [xlm('3.5000000')]);
  it('is claimed inside the taking', () => {
    const tx = take({ link: ready, old });
    expect(names(tx)).toEqual(['changeTrust link', 'claimClaimableBalance link', 'createAccount link', 'changeTrust me', 'payment link', 'changeTrust link', 'accountMerge link']);
    expect(steps(tx)[4]).toMatchObject({ amount: '1.0000000' });
  });
  it('of XLM goes over with the account itself', () =>
    expect(names(take({ link: ready, old: { ...old, asset: Asset.native() }, taker: account(taker, [xlm('5')]) }))).toEqual(['claimClaimableBalance link', 'accountMerge link']));
  it('with too little XLM is refused before it is signed', () => expect(thrown(() => take({ link: account(link, [xlm('3.0000000')]), old })).code).toBe('too-little'));
});

describe('what became of it', () => {
  const [me, from] = [taker.publicKey(), sender.publicKey()];
  const merge = (into: string) => ({ type: 'account_merge', into, transaction_hash: 'aa' });
  const first = { type: 'set_options', signer_key: from };
  it('says who has it', () => {
    expect(rules.goneTo(merge(me), first, me)).toEqual({ is: 'mine', hash: 'aa' });
    expect(rules.goneTo(merge(from), first, me)).toEqual({ is: 'taken-back', hash: 'aa' });
    expect(rules.goneTo(merge(from), first, from)).toEqual({ is: 'taken-back', hash: 'aa', byMe: true });
    expect(rules.goneTo(merge(issuer), first, me)).toEqual({ is: 'taken', hash: 'aa' });
    expect(rules.goneTo(null, null, me)).toEqual({ is: 'nothing' });
  });
});

describe('the link', () => {
  it('is short: a page for each kind of money, and the code and the note after the #', () => {
    const [real, test] = (['mainnet', 'testnet'] as const).map((network) => links.linkCode(sender, network, sequence));
    expect([real, test]).toEqual(['5v9cmkFT11VW1CFFTQmSmBDoR', '9hb49quAnHYENiZW69YDuPR65']);
    expect(links.linkUrl(real, 'mainnet')).toBe('https://app.useveilapp.xyz/m#5v9cmkFT11VW1CFFTQmSmBDoR');
    expect(links.linkUrl(test, 'testnet', 'For the taxi')).toBe('https://app.useveilapp.xyz/mt#9hb49quAnHYENiZW69YDuPR65.For_the_taxi');
  });
  it('is read by eye on two lines, without its note', () => {
    expect(rules.linkLines('https://app.useveilapp.xyz/mt#9hb49quAnHYENiZW69YDuPR65.For_the_taxi')).toEqual(['https://app.useveilapp.xyz/mt#', '9hb49quAnHYENiZW69YDuPR65']);
    expect(rules.linkLines(`https://app.useveilapp.xyz/claim/${'0'.repeat(72)}?network=mainnet#s=${link.secret()}`)).toBeNull();
  });
  it('is refused when its key or its network is not right', () => {
    expect(rules.keyInLink(link.secret())?.publicKey()).toBe(link.publicKey());
    for (const wrong of [null, '', link.publicKey(), `${link.secret().slice(0, -1)}A`]) expect(rules.keyInLink(wrong)).toBeNull();
    for (const wrong of [null, '', 'public', 'Mainnet']) expect(rules.networkInLink(wrong)).toBeNull();
  });
  it('carries a plain note only', () => {
    for (const good of ['', 'For the taxi', 'Thanks, 5 USDC ❤️‍🔥']) expect(rules.noteProblem(good)).toBeNull();
    for (const bad of ['a'.repeat(81), 'see veil.com', 'https://x', 'www.site', 'two\nlines', '<b>', 'a‮b']) expect(rules.noteProblem(bad)).toBeTruthy();
  });
});
