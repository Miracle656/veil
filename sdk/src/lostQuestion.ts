/**
 * A question to the phone (its passkey sheet) that gets no answer any more.
 *
 * When somebody presses Home while the sheet is open, and comes back by the app's icon,
 * Android closes the sheet without a word. One that is asked while the app is away it does
 * not show at all. Whoever waits for the answer would wait for ever.
 */

/** The app is in front this long without an answer. Android itself waits three seconds for a password manager before the sheet opens. */
const LOST_AFTER_MS = 5_000;

/** As much of React Native's AppState as this needs. */
export interface AppInFront {
    currentState: string;
    addEventListener(type: 'change', hear: (state: string) => void): { remove(): void };
}

/**
 * The answer to `question`, or null when it is lost: the app was away while the question was
 * open, is in front again, and stays there without an answer. With the sheet over it the app
 * is not in front, so a sheet that is there is waited for. A later answer changes nothing.
 */
export function answerOrLost<T>(question: Promise<T>, app: AppInFront): Promise<T | null> {
    return new Promise((resolve, reject) => {
        let away = app.currentState === 'background';
        let lost: ReturnType<typeof setTimeout> | undefined;
        const heard = app.addEventListener('change', (state) => {
            clearTimeout(lost);
            if (state === 'background') away = true;
            else if (away && state === 'active') lost = setTimeout(() => { stop(); resolve(null); }, LOST_AFTER_MS);
        });
        const stop = () => {
            clearTimeout(lost);
            heard.remove();
        };
        void question.then(resolve, reject).finally(stop);
    });
}
