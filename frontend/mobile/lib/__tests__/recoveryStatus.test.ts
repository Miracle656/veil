import { describe, expect, it } from '@jest/globals';
import { deriveRecoveryStatus, prfStateFromSource } from '../recoveryStatus';

const wallet = { walletAddress: 'C123', signerSecret: 'S123' };
describe('deriveRecoveryStatus', () => {
  it('does not claim coverage before PRF is checked', () => {
    const status = deriveRecoveryStatus({
      ...wallet,
      prf: 'unverified',
      backupLastExportedAt: null,
      recoveryServerCount: 0,
    });
    expect(status.overall).toBe('none');
    expect(status.mechanisms[0]).toMatchObject({ ready: false, needsCheck: true });
    expect(status.mechanisms[0].action).toBe('Check passkey');
  });
  it('keeps cancelled and failed checks retryable', () => {
    for (const prf of ['cancelled', 'failed'] as const) {
      const status = deriveRecoveryStatus({
        ...wallet,
        prf,
        backupLastExportedAt: null,
        recoveryServerCount: 0,
      });
      expect(status.mechanisms[0]).toMatchObject({
        ready: false,
        needsCheck: true,
        action: 'Check passkey',
      });
    }
  });
  it('does not retry an unsupported passkey and asks to save the key of the spending account', () => {
    const status = deriveRecoveryStatus({
      ...wallet,
      prf: 'unsupported',
      backupLastExportedAt: null,
      recoveryServerCount: 0,
    });
    expect(status.mechanisms[0]).toMatchObject({
      ready: false,
      needsCheck: false,
      action: 'Save spending key',
    });
    expect(status.mechanisms[0].detail).toContain('cannot give the part that finds this wallet');
  });
  it('reports partial cover when only a backup exists', () => {
    const status = deriveRecoveryStatus({
      ...wallet,
      prf: 'missing',
      backupLastExportedAt: 123,
      recoveryServerCount: 0,
    });
    expect(status.summary).toBe('1 of 3 recovery mechanisms ready');
    expect(status.overall).toBe('partial');
  });
  it('requires all independent mechanisms for full coverage', () => {
    const status = deriveRecoveryStatus({
      ...wallet,
      prf: 'ready',
      backupLastExportedAt: 123,
      recoveryServerCount: 2,
    });
    expect(status.overall).toBe('full');
    expect(status.readyCount).toBe(3);
  });
  it('never reports coverage without a wallet signer', () => {
    const status = deriveRecoveryStatus({
      walletAddress: null,
      signerSecret: null,
      prf: 'ready',
      backupLastExportedAt: 123,
      recoveryServerCount: 2,
    });
    expect(status.readyCount).toBe(0);
    expect(status.overall).toBe('none');
  });

  // #1178 — the recorded fee-payer source answers "is this wallet PRF-backed?"
  // without prompting, and each answer speaks in consequences.

  it('answers PRF-backed from the creation record without a prompt', () => {
    const status = deriveRecoveryStatus({
      ...wallet,
      prf: prfStateFromSource('prf'),
      backupLastExportedAt: null,
      recoveryServerCount: 0,
    });
    expect(status.mechanisms[0]).toMatchObject({ ready: true, needsCheck: false });
    expect(status.mechanisms[0].detail).toContain('passkey alone restores this wallet');
  });

  it('says what a recorded random fee payer means and offers the in-place repair', () => {
    const status = deriveRecoveryStatus({
      ...wallet,
      prf: prfStateFromSource('random'),
      backupLastExportedAt: null,
      recoveryServerCount: 0,
    });
    expect(status.mechanisms[0]).toMatchObject({
      ready: false,
      needsCheck: true,
      action: 'Repair with passkey',
    });
    // Consequences, not mechanism: what fails, what keeps working, the way out.
    expect(status.mechanisms[0].detail).toContain('lives only on this phone');
    expect(status.mechanisms[0].detail).toContain('would be lost with it');
    expect(status.mechanisms[0].detail).toContain('moves everything in that account');
  });

  it('counts a legacy credential-id wallet as recoverable, with the caution spelled out', () => {
    const status = deriveRecoveryStatus({
      ...wallet,
      prf: prfStateFromSource('credential-id'),
      backupLastExportedAt: null,
      recoveryServerCount: 0,
    });
    expect(status.mechanisms[0]).toMatchObject({ ready: true, needsCheck: false });
    expect(status.mechanisms[0].detail).toContain('somebody else could work out');
    expect(status.mechanisms[0].detail).toContain('Keep only a little money');
  });

  it('gives a keypair-mode wallet no passkey path and points at the backup', () => {
    const status = deriveRecoveryStatus({
      ...wallet,
      prf: prfStateFromSource('keypair'),
      backupLastExportedAt: null,
      recoveryServerCount: 0,
    });
    expect(status.mechanisms[0]).toMatchObject({
      ready: false,
      needsCheck: false,
      action: 'Create an encrypted backup',
    });
    expect(status.mechanisms[0].detail).toContain('has no passkey');
  });

  it('explains a funded, unrepairable fee payer in consequences and offers saving key', () => {
    const status = deriveRecoveryStatus({
      ...wallet,
      prf: 'funded',
      backupLastExportedAt: null,
      recoveryServerCount: 0,
    });
    expect(status.mechanisms[0]).toMatchObject({
      ready: false,
      needsCheck: false,
      action: 'Save spending key',
    });
    expect(status.mechanisms[0].detail).toContain('nothing was changed');
    expect(status.mechanisms[0].detail).not.toMatch(/try again later/i);
    expect(status.mechanisms[0].detail).not.toMatch(/try this check again later/i);
  });

  it.each([
    [
      'destination-reserve',
      'Your spending account needs about 1 more XLM before it can be moved. Send it to your spending address, then press the check again.',
    ],
    [
      'too-little-for-fee',
      'Your spending account needs about 1 more XLM before it can be moved. Send it to your spending address, then press the check again.',
    ],
    [
      'pool-shares',
      'It holds liquidity pool shares, which cannot be moved automatically. Withdraw your pool shares, then press the check again.',
    ],
    [
      'open-offers',
      'It has open trading offers that lock its balance. Cancel your open offers, then press the check again.',
    ],
    [
      'frozen-asset',
      'An asset issuer has frozen one of its trustlines, so it cannot be transferred. Contact the asset issuer or save your spending key.',
    ],
    [
      'sponsorship',
      'It is involved in account or entry sponsorship. Remove any active sponsorships, then press the check again.',
    ],
    [
      'too-many-assets',
      'It holds more assets than can be moved in a single transaction. Consolidate or send some assets to another account, then press the check again.',
    ],
    [
      'no-destination-key',
      'The destination account key was not available to establish required trustlines. Save your spending key to protect your funds.',
    ],
    [
      'funded',
      'Save its key here. A recovery file does not include that key.',
    ],
  ])(
    'gives %s its own tested sentence and offers saving the key',
    (reason, expectedFragment) => {
      const status = deriveRecoveryStatus({
        ...wallet,
        prf: reason as any,
        backupLastExportedAt: null,
        recoveryServerCount: 0,
      });
      expect(status.mechanisms[0]).toMatchObject({
        ready: false,
        needsCheck: false,
        action: 'Save spending key',
      });
      expect(status.mechanisms[0].detail).toContain(
        'Veil could not move your spending account to one your passkey can restore, so nothing was changed and your money is where it was.'
      );
      expect(status.mechanisms[0].detail).toContain(expectedFragment);
      expect(status.mechanisms[0].detail).not.toMatch(/try again later/i);
      expect(status.mechanisms[0].detail).not.toMatch(/try this check again later/i);
    }
  );

  it('formats destination-reserve with custom shortfall XLM', () => {
    const status = deriveRecoveryStatus({
      ...wallet,
      prf: 'destination-reserve',
      backupLastExportedAt: null,
      recoveryServerCount: 0,
      moveShortfallXlm: 3,
    });
    expect(status.mechanisms[0].detail).toContain(
      'Your spending account needs about 3 more XLM before it can be moved. Send it to your spending address, then press the check again.'
    );
  });

  it('leaves an unrecorded wallet on the one-prompt check', () => {
    for (const source of ['unknown', null, undefined] as const) {
      expect(prfStateFromSource(source)).toBe('unverified');
    }
    expect(prfStateFromSource('prf')).toBe('ready');
    expect(prfStateFromSource('random')).toBe('random');
    expect(prfStateFromSource('credential-id')).toBe('legacy');
    expect(prfStateFromSource('keypair')).toBe('keypair');
  });
});

describe('after the screen has given up on the passkey', () => {
  // The screen replaces the prompt with a panel headed "Checking again won't
  // help" once two checks in a row have failed. This row went on saying "Try
  // again" beside it, so one screen gave two opposite instructions about the
  // same button.
  const failedTwice = {
    walletAddress: 'CWALLET',
    signerSecret: 'SSECRET',
    prf: 'failed' as const,
    backupLastExportedAt: null,
    recoveryServerCount: 0,
    prfFailedChecks: 2,
  };

  it('stops inviting a check it no longer believes in', () => {
    const prf = deriveRecoveryStatus(failedTwice).mechanisms[0];

    expect(prf.needsCheck).toBe(false);
    expect(prf.detail).not.toContain('Try again');
    expect(prf.action).toBe('Save spending key');
  });

  it('points at the thing that does not depend on the passkey', () => {
    const prf = deriveRecoveryStatus(failedTwice).mechanisms[0];

    expect(prf.detail).toContain('recovery file');
  });

  it('still offers one retry after a single failure', () => {
    // One failure is not a verdict — a cancelled prompt or a flaky read gets
    // another go, which is the case the original wording was written for.
    const prf = deriveRecoveryStatus({ ...failedTwice, prfFailedChecks: 1 }).mechanisms[0];

    expect(prf.needsCheck).toBe(true);
    expect(prf.detail).toContain('Try again');
    expect(prf.action).toBe('Check passkey');
  });

  it('is unchanged when the caller does not count failures', () => {
    const { prfFailedChecks: _omitted, ...withoutCount } = failedTwice;
    const prf = deriveRecoveryStatus(withoutCount).mechanisms[0];

    expect(prf.needsCheck).toBe(true);
    expect(prf.detail).toContain('Try again');
  });
});

describe('a spending key that is on this phone alone', () => {
  const said = (prf: 'random' | 'unsupported' | 'missing' | 'lent-out' | 'open-position' | 'soroswap-shares' | 'deposit-addresses' | 'money-links' | 'not-read') =>
    deriveRecoveryStatus({ walletAddress: 'C', signerSecret: 'S', prf, backupLastExportedAt: null, recoveryServerCount: 0 }).mechanisms[0];

  it('is never said to be in a recovery file', () => {
    for (const prf of ['unsupported', 'missing'] as const) {
      expect(said(prf).detail).toContain('Save the key of your spending account first');
      expect(said(prf).action).toBe('Save spending key');
    }
  });

  it('stays where it is while something would be left behind: what to take out is said, and the same check is offered again', () => {
    expect(said('lent-out').detail).toContain('Open Yield in DeFi');
    for (const prf of ['lent-out', 'open-position', 'soroswap-shares', 'deposit-addresses', 'money-links', 'not-read'] as const) {
      expect(said(prf)).toMatchObject({ needsCheck: true, ready: false, detail: expect.stringMatching(/check again/i) });
    }
  });
});
