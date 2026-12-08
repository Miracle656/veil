import { StrKey } from '@stellar/stellar-sdk';

import { V2_DEPLOYMENTS, getV2Deployment, isV2PreviewOffered, isV2PreviewUsable } from '../config';

describe('v2 preview gating', () => {
  const saved = process.env['EXPO_PUBLIC_V2_PREVIEW'];
  afterEach(() => {
    if (saved === undefined) delete process.env['EXPO_PUBLIC_V2_PREVIEW'];
    else process.env['EXPO_PUBLIC_V2_PREVIEW'] = saved;
  });

  it('is never usable on mainnet, whatever the build says', () => {
    process.env['EXPO_PUBLIC_V2_PREVIEW'] = '1';
    expect(getV2Deployment('mainnet')).toBeNull();
    expect(isV2PreviewUsable('mainnet', true)).toBe(false);
    expect(isV2PreviewUsable('mainnet', false)).toBe(false);
    expect(V2_DEPLOYMENTS.mainnet).toBeUndefined();
  });

  it('is hidden in a release build unless the flag is set', () => {
    delete process.env['EXPO_PUBLIC_V2_PREVIEW'];
    expect(isV2PreviewOffered(false)).toBe(false);
    expect(isV2PreviewUsable('testnet', false)).toBe(false);
    process.env['EXPO_PUBLIC_V2_PREVIEW'] = 'true';
    expect(isV2PreviewOffered(false)).toBe(true);
    expect(isV2PreviewUsable('testnet', false)).toBe(true);
  });

  it('is shown in a development build', () => {
    delete process.env['EXPO_PUBLIC_V2_PREVIEW'];
    expect(isV2PreviewUsable('testnet', true)).toBe(true);
  });

  it('holds four valid contract addresses for testnet', () => {
    const d = getV2Deployment('testnet')!;
    const all = [d.factory, d.webauthnVerifier, d.ed25519Verifier, d.mldsaVerifier];
    for (const address of all) expect(StrKey.isValidContract(address)).toBe(true);
    expect(new Set(all).size).toBe(4);
  });
});
