const mockIsWalletDeployed = jest.fn();
const mockGetSignerSecret = jest.fn();
const mockGetPasskeyPublicKey = jest.fn();
const mockSetPasskeyPublicKey = jest.fn();
const mockGetFeePayerAddress = jest.fn();
const mockReadBreadcrumbs = jest.fn();
const mockComputeWalletAddress = jest.fn();
const mockRecoverWalletPublicKey = jest.fn();
const mockAssertXlm = jest.fn();
let mockPassphrase = 'Public Global Stellar Network ; September 2015';

jest.mock('../contractSpend', () => ({
  isWalletDeployed: (...a: unknown[]) => mockIsWalletDeployed(...a),
}));
jest.mock('../walletStore', () => ({
  getSignerSecret: () => mockGetSignerSecret(),
  getPasskeyPublicKey: () => mockGetPasskeyPublicKey(),
  setPasskeyPublicKey: (...a: unknown[]) => mockSetPasskeyPublicKey(...a),
}));
jest.mock('../activity', () => ({
  getFeePayerAddress: () => mockGetFeePayerAddress(),
}));
jest.mock('../walletBreadcrumbs', () => ({
  readBreadcrumbs: (...a: unknown[]) => mockReadBreadcrumbs(...a),
}));
jest.mock('../network', () => ({
  getNetwork: () => ({ factoryContractId: 'CFACTORY', networkPassphrase: mockPassphrase }),
}));
jest.mock('../feePayerCheck', () => ({
  ...jest.requireActual('../feePayerCheck'),
  assertFeePayerCanCoverFee: (...a: unknown[]) => mockAssertXlm(...a),
}));
jest.mock('../recoverPasskeyKey', () => ({
  recoverWalletPublicKey: (...a: unknown[]) => mockRecoverWalletPublicKey(...a),
}));
jest.mock('@veil/sdk', () => ({
  computeWalletAddress: (...a: unknown[]) => mockComputeWalletAddress(...a),
  createKeypairSigner: (kp: { publicKey(): string }) => ({ publicKey: kp.publicKey(), signTransaction: jest.fn() }),
}));

import { Account, Keypair, Networks, Operation, TransactionBuilder } from '@stellar/stellar-sdk';

import { deployWalletIfNeeded, resolveWalletPublicKey } from '../deployWallet';
import { XLM_FOR } from '../feePayerCheck';

const WALLET = 'CABCH3GZPGJOOZXPLN4EBXTLZSV6BUGFBXIKMNO2VJIPZ7ERENL7PCJ7';
const SPENDING = Keypair.random();
const KEY = new Uint8Array(65).fill(7);
KEY[0] = 0x04;
const KEY_HEX = Buffer.from(KEY).toString('hex');

beforeEach(() => {
  jest.resetAllMocks();
  mockPassphrase = Networks.PUBLIC;
  mockSetPasskeyPublicKey.mockResolvedValue(undefined);
});

describe('resolveWalletPublicKey', () => {
  it('uses the secure-store key when it derives to this wallet', async () => {
    mockGetPasskeyPublicKey.mockResolvedValue(KEY_HEX);
    mockComputeWalletAddress.mockReturnValue(WALLET);

    const key = await resolveWalletPublicKey(WALLET);

    expect(Buffer.from(key!).toString('hex')).toBe(KEY_HEX);
    expect(mockReadBreadcrumbs).not.toHaveBeenCalled();
  });

  it('ignores a stored key that derives to a different wallet', async () => {
    // Deploying with it would create a different, empty contract and leave the
    // funds where they are.
    mockGetPasskeyPublicKey.mockResolvedValue(KEY_HEX);
    mockComputeWalletAddress.mockReturnValue('COTHERWALLET');
    mockGetFeePayerAddress.mockResolvedValue('GSPENDING');
    mockReadBreadcrumbs.mockResolvedValue(null);

    await expect(resolveWalletPublicKey(WALLET)).resolves.toBeNull();
  });

  it('falls back to the on-chain recovery entries, and remembers the key', async () => {
    // The reported case: a recovered wallet with no key on the device.
    mockGetPasskeyPublicKey.mockResolvedValue(null);
    mockGetFeePayerAddress.mockResolvedValue('GSPENDING');
    mockReadBreadcrumbs.mockResolvedValue({ walletAddress: WALLET, publicKeyBytes: KEY, hasLegacyWalletEntry: true });

    const key = await resolveWalletPublicKey(WALLET);

    expect(key).toBe(KEY);
    expect(mockReadBreadcrumbs).toHaveBeenCalledWith('GSPENDING');
    expect(mockSetPasskeyPublicKey).toHaveBeenCalledWith(KEY_HEX);
  });

  it('refuses recovery entries that belong to a different wallet', async () => {
    mockGetPasskeyPublicKey.mockResolvedValue(null);
    mockGetFeePayerAddress.mockResolvedValue('GSPENDING');
    mockReadBreadcrumbs.mockResolvedValue({ walletAddress: 'COTHERWALLET', publicKeyBytes: KEY, hasLegacyWalletEntry: false });

    await expect(resolveWalletPublicKey(WALLET)).resolves.toBeNull();
  });
});

describe('deployWalletIfNeeded', () => {
  it('does nothing for a wallet already on chain', async () => {
    mockIsWalletDeployed.mockResolvedValue(true);
    const deploy = jest.fn();

    expect(await deployWalletIfNeeded(deploy, WALLET)).toBe(false);

    expect(deploy).not.toHaveBeenCalled();
  });

  it('deploys with a signer for the spending key (never the secret) and the resolved public key', async () => {
    mockIsWalletDeployed.mockResolvedValue(false);
    mockGetSignerSecret.mockResolvedValue(SPENDING.secret());
    mockGetPasskeyPublicKey.mockResolvedValue(null);
    mockGetFeePayerAddress.mockResolvedValue('GSPENDING');
    mockReadBreadcrumbs.mockResolvedValue({ walletAddress: WALLET, publicKeyBytes: KEY, hasLegacyWalletEntry: false });
    const deploy = jest.fn().mockResolvedValue({});

    await deployWalletIfNeeded(deploy, WALLET);

    expect(deploy).toHaveBeenCalledTimes(1);
    const [signer, publicKey] = deploy.mock.calls[0];
    // #1312: the SDK throws on a secret string, so deploy must get a TransactionSigner.
    expect(typeof signer).toBe('object');
    expect(signer.publicKey).toBe(SPENDING.publicKey());
    expect(typeof signer.signTransaction).toBe('function');
    expect(JSON.stringify(signer)).not.toContain(SPENDING.secret());
    expect(publicKey).toBe(KEY);
  });

  it('refuses, and says the funds are safe, when even the passkey cannot produce the key', async () => {
    mockIsWalletDeployed.mockResolvedValue(false);
    mockGetSignerSecret.mockResolvedValue('SSECRET');
    mockGetPasskeyPublicKey.mockResolvedValue(null);
    mockGetFeePayerAddress.mockResolvedValue('GSPENDING');
    mockReadBreadcrumbs.mockResolvedValue(null);
    mockRecoverWalletPublicKey.mockResolvedValue(null);
    const deploy = jest.fn();

    await expect(deployWalletIfNeeded(deploy, WALLET)).rejects.toThrow(/funds are safe/);
    expect(deploy).not.toHaveBeenCalled();
  });

  // The wallets this repairs hold real money at an address nothing recorded a
  // key for; without this last resort they stay unspendable forever.
  it('recovers the key from the passkey when nothing stored it, and deploys', async () => {
    mockIsWalletDeployed.mockResolvedValue(false);
    mockGetSignerSecret.mockResolvedValue(SPENDING.secret());
    mockGetPasskeyPublicKey.mockResolvedValue(null);
    mockGetFeePayerAddress.mockResolvedValue('GSPENDING');
    mockReadBreadcrumbs.mockResolvedValue(null);
    mockRecoverWalletPublicKey.mockResolvedValue(KEY);
    const deploy = jest.fn().mockResolvedValue({});

    await deployWalletIfNeeded(deploy, WALLET);

    expect(mockRecoverWalletPublicKey).toHaveBeenCalledWith(WALLET);
    expect(deploy).toHaveBeenCalledWith(expect.objectContaining({ publicKey: SPENDING.publicKey() }), KEY);
  });

  // A preview must never make the phone ask for a fingerprint.
  it('does not prompt the passkey unless the caller asks for it', async () => {
    mockGetPasskeyPublicKey.mockResolvedValue(null);
    mockGetFeePayerAddress.mockResolvedValue('GSPENDING');
    mockReadBreadcrumbs.mockResolvedValue(null);

    expect(await resolveWalletPublicKey(WALLET)).toBeNull();
    expect(mockRecoverWalletPublicKey).not.toHaveBeenCalled();
  });

  it('refuses without a spending key', async () => {
    mockIsWalletDeployed.mockResolvedValue(false);
    mockGetSignerSecret.mockResolvedValue(null);

    await expect(deployWalletIfNeeded(jest.fn(), WALLET)).rejects.toThrow(/No spending key/);
  });

  describe('the XLM and the fee', () => {
    /** The key is on this phone, and the ledger says of the wallet what `made` says. */
    const phone = (made: () => Promise<boolean>) => {
      mockIsWalletDeployed.mockImplementation(made);
      mockGetSignerSecret.mockResolvedValue(SPENDING.secret());
      mockGetPasskeyPublicKey.mockResolvedValue(KEY_HEX);
      mockComputeWalletAddress.mockReturnValue(WALLET);
      mockGetFeePayerAddress.mockResolvedValue('GSPENDING');
    };
    const noAnswer = () => Promise.reject(new Error('Request failed with status code 503'));
    const wallets: [string, () => Promise<boolean>, bigint][] = [
      ['is not made', async () => false, XLM_FOR.making],
      ['is made', async () => true, 0n],
      ['may be made: there was no answer', noAnswer, 0n],
    ];

    it.each(wallets)('looks for all of the XLM at once for a wallet that %s, before anything is asked for or sent', async (_, made, making) => {
      phone(made);
      mockAssertXlm.mockRejectedValue(new Error('too little'));
      const deploy = jest.fn();

      await expect(deployWalletIfNeeded(deploy, WALLET)).rejects.toThrow('too little');
      await expect(deployWalletIfNeeded(deploy, WALLET, 7n)).rejects.toThrow('too little');

      // How much there is has to be known when the wallet is made with it.
      const mustKnow = making > 0n;
      expect(mockAssertXlm.mock.calls).toEqual([['GSPENDING', making + XLM_FOR.moving, mustKnow], ['GSPENDING', making + 7n, mustKnow]]);
      expect(mockGetSignerSecret).not.toHaveBeenCalled();
      expect(mockRecoverWalletPublicKey).not.toHaveBeenCalled();
      expect(deploy).not.toHaveBeenCalled();
    });

    it('goes on without an answer when the factory says that the wallet is made already', async () => {
      phone(noAnswer);
      expect(await deployWalletIfNeeded(jest.fn(async () => ({ alreadyDeployed: true })), WALLET)).toBe(false);
      expect(await deployWalletIfNeeded(jest.fn(async () => ({ alreadyDeployed: false })), WALLET)).toBe(true);
    });

    /** Has the wallet made at `fee`, as the network asks it. Gives whether the key signed. */
    const signsAt = async (fee: number) => {
      phone(async () => false);
      const signed = jest.fn();
      const tx = new TransactionBuilder(new Account(SPENDING.publicKey(), '1'), { fee: String(fee), networkPassphrase: mockPassphrase }).addOperation(Operation.bumpSequence({ bumpTo: '0' })).setTimeout(30).build();
      await deployWalletIfNeeded(async (signer) => signed(await signer.signTransaction(tx.toXDR(), { networkPassphrase: mockPassphrase })), WALLET);
      return signed.mock.calls.length === 1;
    };

    it('does not sign a fee far above the usual, with real money', async () => {
      expect(await signsAt(5_000_000)).toBe(true);
      await expect(signsAt(5_000_001)).rejects.toThrow('The network asks 0.51 XLM for this just now, far more than usual. Nothing was sent. Try again later.');
      mockPassphrase = Networks.TESTNET;
      expect(await signsAt(60_000_000)).toBe(true);
    });
  });
});
