import {
  maybeRegisterForPush,
  notificationQuestionSettled,
  resetPushRegistrationForTests,
} from '../usePushRegistration';
import type { PushRegistrationResult } from '../../lib/pushToken';

jest.mock('expo-notifications', () => ({
  addPushTokenListener: jest.fn(() => ({ remove: jest.fn() })),
}));
jest.mock('expo-router', () => ({ useSegments: jest.fn(() => []) }));

function deps(
  result: PushRegistrationResult = { status: 'registered', token: 'ExponentPushToken[x]' },
  address: string | null = 'CWALLET',
) {
  return {
    walletAddress: jest.fn(async () => address),
    register: jest.fn(async () => result),
    watch: jest.fn(() => jest.fn()),
    toured: jest.fn(async () => true),
  };
}

describe('maybeRegisterForPush', () => {
  beforeEach(() => resetPushRegistrationForTests());

  it('does not ask for permission before the user reaches the app (onboarding)', async () => {
    const d = deps();

    await maybeRegisterForPush(false, d);

    expect(d.walletAddress).not.toHaveBeenCalled();
    expect(d.register).not.toHaveBeenCalled();
  });

  it('does not ask until a wallet exists', async () => {
    const d = deps(undefined, null);

    await maybeRegisterForPush(true, d);

    expect(d.register).not.toHaveBeenCalled();
  });

  it('waits until the first tour is over, and then asks', async () => {
    const d = deps();
    d.toured.mockResolvedValueOnce(false);

    await maybeRegisterForPush(true, d);
    expect(d.register).not.toHaveBeenCalled();

    await maybeRegisterForPush(true, d);
    expect(d.register).toHaveBeenCalledTimes(1);
  });

  it('registers once a wallet exists, and watches for token rotation', async () => {
    const d = deps();

    await maybeRegisterForPush(true, d);

    expect(d.register).toHaveBeenCalledTimes(1);
    expect(d.watch).toHaveBeenCalledTimes(1);
  });

  it('tries once per app session, not on every tab change', async () => {
    const d = deps();

    await maybeRegisterForPush(true, d);
    await maybeRegisterForPush(true, d);

    expect(d.register).toHaveBeenCalledTimes(1);
    expect(d.watch).toHaveBeenCalledTimes(1);
  });

  it.each([['denied'], ['unsupported'], ['no-project-id'], ['disabled']] as const)(
    'does not watch for rotation after %s, since there is nothing to re-register',
    async (status) => {
      const d = deps({ status } as PushRegistrationResult);

      await maybeRegisterForPush(true, d);

      expect(d.watch).not.toHaveBeenCalled();
    },
  );
});

describe('notificationQuestionSettled', () => {
  beforeEach(() => resetPushRegistrationForTests());

  it('says yes once the question has been answered, whatever the answer', async () => {
    const waiting = notificationQuestionSettled();
    await maybeRegisterForPush(true, deps({ status: 'denied' }));
    expect(await waiting).toBe(true);
    expect(await notificationQuestionSettled()).toBe(true);
  });

  it('says no while the question may still be on screen', async () => {
    let answer: (result: PushRegistrationResult) => void = () => undefined;
    const open = maybeRegisterForPush(true, {
      ...deps(),
      register: () => new Promise((resolve) => (answer = resolve)),
    });
    expect(await notificationQuestionSettled(5)).toBe(false);
    answer({ status: 'denied' });
    await open;
    expect(await notificationQuestionSettled(5)).toBe(true);
  });
});
