const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/**
 * Default label for a new passkey, as the platform's own chooser shows it:
 * `Veil 30 Oct 2026 (a3f1)`. The day is what a person remembers, and a short tag
 * off the user handle tells two made on the same day apart. The wallet's address
 * is not known yet: it comes from the public key that this registration returns.
 */
export function defaultPasskeyLabel(userId: Uint8Array, now: Date = new Date()): string {
    const tag = Array.from(userId.subarray(0, 2), (byte) => byte.toString(16).padStart(2, '0')).join('');
    return `Veil ${now.getUTCDate()} ${MONTHS[now.getUTCMonth()]} ${now.getUTCFullYear()} (${tag})`;
}
