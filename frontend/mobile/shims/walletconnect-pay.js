/**
 * Stand-in for `@walletconnect/pay` (see metro.slim.js). WalletKit asks
 * `isAvailable()` once and goes on without payments when the answer is no, which
 * is the same path it takes on a phone where the native half is missing.
 */
export class WalletConnectPay {
  static isAvailable() {
    return false;
  }

  constructor() {
    throw new Error('WalletConnect Pay is not part of Veil.');
  }
}

export default WalletConnectPay;
