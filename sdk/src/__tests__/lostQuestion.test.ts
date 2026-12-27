/**
 * When a question of the phone counts as lost. Android closes the passkey sheet without
 * a word when the app it lies over is opened again by its icon.
 */

import { answerOrLost } from '../lostQuestion';

type Heard = (state: string) => void;

/** React Native's AppState, moved by hand. */
function phone(currentState = 'active') {
    const heard = new Set<Heard>();
    return {
        currentState,
        listening: () => heard.size,
        addEventListener: (_type: 'change', hear: Heard) => {
            heard.add(hear);
            return { remove: () => void heard.delete(hear) };
        },
        /** The app goes away (also when the sheet opens over it) or comes back. */
        now(state: 'active' | 'inactive' | 'background') {
            this.currentState = state;
            for (const hear of [...heard]) hear(state);
        },
    };
}

/** A question to the phone, and what became of it: 'open' until it has an end. */
function ask(app: ReturnType<typeof phone>) {
    let answer: (value: string) => void = () => undefined;
    let refuse: (error: Error) => void = () => undefined;
    const asked = { end: 'open' as unknown, answer: (value: string) => answer(value), refuse: (error: Error) => refuse(error) };
    void answerOrLost(new Promise<string>((yes, no) => { answer = yes; refuse = no; }), app).then(
        (value) => { asked.end = value; },
        (error) => { asked.end = error; },
    );
    return asked;
}

const wait = (ms: number) => jest.advanceTimersByTimeAsync(ms);

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

describe('a question to the phone', () => {
    it('has no answer any more when the app was left and stays in front without one', async () => {
        const app = phone();
        const asked = ask(app);
        await wait(1_500);
        app.now('background'); // the sheet
        await wait(20_000); // Home, then the app's icon
        app.now('active');
        await wait(4_900);
        expect(asked.end).toBe('open');
        await wait(200);
        expect(asked.end).toBeNull();
        expect(app.listening()).toBe(0);
        // An answer that comes after that changes nothing.
        asked.answer('late');
        await wait(0);
        expect(asked.end).toBeNull();
    });

    it('takes the answer that comes just after the return', async () => {
        const app = phone();
        const asked = ask(app);
        app.now('background');
        await wait(90_000);
        app.now('active');
        await wait(300);
        asked.answer('signature');
        await wait(0);
        expect(asked.end).toBe('signature');
        expect(app.listening()).toBe(0);
        expect(jest.getTimerCount()).toBe(0);
    });

    it('waits for a sheet that opens late', async () => {
        const app = phone();
        const asked = ask(app);
        await wait(60_000);
        expect(asked.end).toBe('open');
        app.now('background');
        await wait(5_000);
        app.now('active');
        asked.answer('signature');
        await wait(0);
        expect(asked.end).toBe('signature');
    });

    it('waits as long as the app is not in front, however often it was left', async () => {
        const app = phone();
        const asked = ask(app);
        app.now('background');
        await wait(3_000);
        app.now('active');
        await wait(4_000);
        app.now('background');
        await wait(3_600_000);
        expect(asked.end).toBe('open');
        app.now('active');
        await wait(4_000);
        asked.answer('signature');
        await wait(0);
        expect(asked.end).toBe('signature');
    });

    it('counts one that was asked while the app was away: Android never shows it', async () => {
        const app = phone('background');
        const asked = ask(app);
        await wait(10_000);
        app.now('active');
        await wait(5_100);
        expect(asked.end).toBeNull();
    });

    it('waits for a second sheet right after the first one', async () => {
        // The first sheet has closed, and the app is not in front again yet.
        const app = phone('background');
        const asked = ask(app);
        await wait(200);
        app.now('active');
        // Android gives the password managers three seconds.
        await wait(4_000);
        app.now('background');
        await wait(60_000);
        app.now('active');
        asked.answer('signature');
        await wait(0);
        expect(asked.end).toBe('signature');
    });

    it('does not count a moment in which an iPhone only covers the app', async () => {
        const app = phone();
        const asked = ask(app);
        app.now('inactive');
        app.now('active');
        await wait(60_000);
        expect(asked.end).toBe('open');
    });

    it('passes on what the phone refused', async () => {
        const app = phone();
        const asked = ask(app);
        app.now('background');
        app.now('active');
        asked.refuse(new Error('UserCancelled'));
        await wait(0);
        expect(asked.end).toEqual(new Error('UserCancelled'));
        expect(app.listening()).toBe(0);
        expect(jest.getTimerCount()).toBe(0);
    });
});
