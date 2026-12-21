/**
 * Moving a v1 wallet's funds to its v2 wallet.
 *
 * A v1 wallet cannot be changed in place, so migration is: open the v2 wallet
 * (same passkey, plus the post-quantum key derived from it), then send each
 * balance across with ordinary passkey-signed v1 transfers. This module is the
 * pure planning half, so it can be tested and shown to the user before anything
 * is signed. Executing a step is the app's existing v1 transfer.
 */

export type TokenBalance = {
    /** Token contract address (C...). */
    token: string;
    /** Display code, e.g. "USDC". Not used for any decision. */
    code: string;
    /** Balance in the token's smallest unit. */
    amount: bigint;
    /**
     * Whether the v2 wallet can hold this token right now. A contract address
     * needs no trustline, so this is false only when the token itself refuses
     * the destination (for example a regulated asset awaiting approval).
     */
    receivable: boolean;
};

export type MigrationStep = {
    token: string;
    code: string;
    amount: bigint;
    from: string;
    to: string;
};

export type MigrationPlan = {
    from: string;
    to: string;
    /** Transfers to sign, in order. */
    steps: MigrationStep[];
    /** Balances left behind, each with the reason. */
    skipped: { token: string; code: string; amount: bigint; reason: 'zero' | 'not-receivable' }[];
};

export function planMigration(opts: {
    /** The v1 wallet (C...). */
    from: string;
    /** The v2 wallet (C...). */
    to: string;
    balances: TokenBalance[];
}): MigrationPlan {
    if (opts.from === opts.to) throw new Error('The old and new wallet are the same address.');
    const seen = new Set<string>();
    const plan: MigrationPlan = { from: opts.from, to: opts.to, steps: [], skipped: [] };
    for (const b of opts.balances) {
        if (seen.has(b.token)) throw new Error(`Token ${b.token} is listed twice.`);
        seen.add(b.token);
        if (b.amount < 0n) throw new Error(`Balance of ${b.code} is negative.`);
        if (b.amount === 0n) {
            plan.skipped.push({ token: b.token, code: b.code, amount: b.amount, reason: 'zero' });
        } else if (!b.receivable) {
            plan.skipped.push({ token: b.token, code: b.code, amount: b.amount, reason: 'not-receivable' });
        } else {
            plan.steps.push({ token: b.token, code: b.code, amount: b.amount, from: opts.from, to: opts.to });
        }
    }
    return plan;
}

export type MigrationProgress = {
    done: MigrationStep[];
    failed?: { step: MigrationStep; error: string };
    remaining: MigrationStep[];
};

/**
 * Run a plan one transfer at a time. Before each transfer it re-reads the
 * balance and sends what is really there, so a retry after a partial run never
 * sends twice and never tries to send more than the wallet holds. It stops at
 * the first failure and reports what is left; calling it again resumes.
 */
export async function runMigration(
    plan: MigrationPlan,
    io: {
        /** Current balance of `token` held by `owner`, smallest unit. */
        balanceOf(token: string, owner: string): Promise<bigint>;
        /** Send `amount` of `token` from the v1 wallet to the v2 wallet. Resolves once confirmed. */
        transfer(step: MigrationStep): Promise<void>;
        onProgress?(progress: MigrationProgress): void;
    },
): Promise<MigrationProgress> {
    const done: MigrationStep[] = [];
    const steps = [...plan.steps];
    while (steps.length > 0) {
        const planned = steps[0]!;
        try {
            const live = await io.balanceOf(planned.token, plan.from);
            if (live > 0n) {
                const step = { ...planned, amount: live };
                await io.transfer(step);
                done.push(step);
            }
            steps.shift();
            io.onProgress?.({ done: [...done], remaining: [...steps] });
        } catch (err) {
            const progress: MigrationProgress = {
                done,
                failed: { step: planned, error: err instanceof Error ? err.message : String(err) },
                remaining: steps,
            };
            io.onProgress?.(progress);
            return progress;
        }
    }
    return { done, remaining: [] };
}
