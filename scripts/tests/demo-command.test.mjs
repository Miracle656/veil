import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { LIVE, readArgs } from '../../frontend/wallet/e2e-live/full-orbit/args.mjs';
import { findTransaction, sayGuard } from '../../frontend/wallet/e2e-live/full-orbit/ledger.mjs';

const PAGES = ['perps', 'yield', 'agent', 'addresses'];
const HASH = 'ab'.repeat(32);
const answer = (status, body) => ({ ok: status === 200, status, json: async () => body });

/** Horizon, with these answers one after the other. An error among them means that it did not answer. */
function horizon(...answers) {
  const asked = [];
  return {
    asked,
    ask: async (url) => {
      asked.push(url);
      const next = answers[Math.min(asked.length, answers.length) - 1];
      if (next instanceof Error) throw next;
      return next;
    },
    pauseMs: 0,
  };
}

describe('npm run demo', () => {
  test('uses every page of the live site when nothing else is asked for', () => {
    assert.deepEqual(readArgs([], PAGES), { url: LIVE, pages: PAGES, watch: false });
  });

  test('takes the address of another copy, some of the pages, and open windows', () => {
    assert.deepEqual(readArgs(['http://localhost:3000/', '--only', 'yield,agent', '--watch'], PAGES), {
      url: 'http://localhost:3000',
      pages: ['yield', 'agent'],
      watch: true,
    });
  });

  test('says what it takes when a word or a page is unknown', () => {
    assert.match(readArgs(['mainnet'], PAGES).error, /I don't know "mainnet"\.\nUsage: npm run demo/);
    assert.match(readArgs(['--only', 'stocks'], PAGES).error, /--only takes perps, yield, agent, addresses\./);
    assert.match(readArgs(['--only'], PAGES).error, /--only takes/);
  });
});

describe('looking a transaction up on Stellar', () => {
  test('says in which ledger it is', async () => {
    const net = horizon(answer(200, { successful: true, ledger: 7 }));
    assert.deepEqual(await findTransaction(HASH, net), { ok: true, said: 'in ledger 7' });
    assert.deepEqual(net.asked, [`https://horizon-testnet.stellar.org/transactions/${HASH}`]);
  });

  test('asks again while a new one is not there yet, or Horizon does not answer', async () => {
    const net = horizon(answer(404), new Error('offline'), answer(503), answer(200, { successful: true, ledger: 8 }));
    assert.deepEqual(await findTransaction(HASH, net), { ok: true, said: 'in ledger 8' });
    assert.equal(net.asked.length, 4);
  });

  test('a transaction that failed on Stellar does not count as one that went through', async () => {
    const net = horizon(answer(200, { successful: false, ledger: 9 }));
    assert.deepEqual(await findTransaction(HASH, net), { ok: false, said: 'FAILED in ledger 9' });
  });

  test('gives up on one that never comes', async () => {
    const net = { ...horizon(answer(404)), tries: 3 };
    assert.deepEqual(await findTransaction(HASH, net), { ok: false, said: 'not found on Stellar' });
    assert.equal(net.asked.length, 3);
  });
});

describe("the price guard's answer in words", () => {
  const dollars = (amount) => BigInt(Math.round(amount * 100)) * 10n ** 12n;

  test('gives the price, and what each oracle said', () => {
    assert.equal(
      sayGuard({
        verdict: ['Accepted'],
        price: dollars(48646.09),
        readings: [
          ['Fresh', dollars(48610.33), 1n],
          ['Fresh', dollars(48646.09), 1n],
          ['Fresh', dollars(48697.42), 1n],
        ],
      }),
      'Bitcoin: $48646.09 (Accepted). Reflector $48610.33, RedStone $48646.09, Chainlink $48697.42.',
    );
  });

  test('says which readings it set aside, and that there is no price', () => {
    assert.equal(
      sayGuard({
        verdict: ['TooFewFreshFeeds'],
        price: undefined,
        readings: [['Fresh', dollars(48610.33), 1n], ['Stale', dollars(48000), 1n], ['Missing']],
      }),
      'Bitcoin: no price (TooFewFreshFeeds). Reflector $48610.33, RedStone $48000.00 (stale), Chainlink (missing).',
    );
  });
});
