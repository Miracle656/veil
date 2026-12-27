import type { ReactElement } from 'react';
import { Text } from 'react-native';

import { clearNetworkOverride, hydrateNetwork, setNetwork } from '../../lib/network';
import { OnNetwork } from '../OnNetwork';
import { NetworkMoved } from '../read';
import { useDoing } from '../useDoing';
import { forgetReads, useRead, type Read } from '../useRead';

type Tree = {
  update: (element: ReactElement) => void;
  unmount: () => void;
  root: { findByType: (type: unknown) => { props: { children: string; onPress: () => void } } };
};
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { act, create } = require('react-test-renderer') as {
  act: ((work: () => Promise<unknown>) => Promise<void>) & ((work: () => void) => void);
  create: (element: ReactElement) => Tree;
};

let tree: Tree | null = null;
beforeEach(async () => {
  await hydrateNetwork();
  await clearNetworkOverride();
});
afterEach(() => {
  act(() => tree?.unmount());
  tree = null;
  jest.useRealTimers();
});

const settle = () => act(async () => { for (let i = 0; i < 6; i++) await Promise.resolve(); });

describe('useRead', () => {
  let now: Read<string> & { again: () => void };
  function Screen({ read, every, pause }: { read: ((stop: AbortSignal) => Promise<string>) | null; every?: number; pause?: boolean }) {
    now = useRead(read, { every, pause });
    return null;
  }
  const show = async (element: ReactElement) => {
    act(() => {
      if (tree) tree.update(element);
      else tree = create(element);
    });
    await settle();
  };

  it('reads, reads again on time, and keeps what it had when that fails', async () => {
    jest.useFakeTimers();
    const read = jest.fn().mockResolvedValueOnce('one').mockRejectedValueOnce(new Error('Network request failed')).mockResolvedValue('three');
    act(() => { tree = create(<Screen read={read} every={1000} />); });
    expect(now.is).toBe('reading');
    await settle();
    expect(now).toMatchObject({ is: 'ready', value: 'one', trouble: null });
    act(() => jest.advanceTimersByTime(1000));
    await settle();
    expect(now).toMatchObject({ is: 'ready', value: 'one', trouble: expect.stringContaining('did not answer') });
    act(() => now.again());
    await settle();
    expect(now).toMatchObject({ is: 'ready', value: 'three', trouble: null });
  });

  it('says why nothing could be read, waits while paused, and shows nothing of another question', async () => {
    const no = jest.fn().mockRejectedValue(new Error('The pools could not be read just now.'));
    await show(<Screen read={no} pause />);
    expect(no).not.toHaveBeenCalled();
    await show(<Screen read={no} />);
    expect(now).toMatchObject({ is: 'failed', message: 'The pools could not be read just now.' });
    let give = (_: string) => {};
    const later = () => new Promise<string>((resolve) => { give = resolve; });
    await show(<Screen read={later} />);
    expect(now.is).toBe('reading');
    await act(async () => give('other'));
    expect(now).toMatchObject({ is: 'ready', value: 'other' });
  });

  // Breaks: "Try again" is pressed on a bad connection, and nothing on the page moves.
  it('says that it reads as soon as it is asked for again after a failure', async () => {
    const read = jest.fn().mockRejectedValueOnce(new Error('The pools could not be read just now.')).mockResolvedValue('two');
    await show(<Screen read={read} />);
    expect(now.is).toBe('failed');
    act(() => now.again());
    expect(now.is).toBe('reading');
    await settle();
    expect(now).toMatchObject({ is: 'ready', value: 'two' });
  });

  it('shows what a card read a moment ago while it reads again, and forgets it when money moves, with time and on the other network', async () => {
    jest.useFakeTimers();
    const read = jest.fn().mockResolvedValue('one');
    const Card = ({ open }: { open: boolean }) => {
      now = useRead(open ? read : null, { last: read });
      return null;
    };
    const openAnew = async () => {
      act(() => tree?.unmount());
      act(() => { tree = create(<Card open={false} />); });
      return now;
    };
    expect((await openAnew()).is).toBe('reading');
    act(() => tree!.update(<Card open />));
    await settle();
    expect(await openAnew()).toMatchObject({ is: 'ready', value: 'one' });

    // Read again, and it fails: the value stays, with the trouble.
    read.mockRejectedValueOnce(new Error('Network request failed'));
    act(() => tree!.update(<Card open />));
    expect(now).toMatchObject({ is: 'ready', value: 'one', trouble: null });
    await settle();
    expect(now).toMatchObject({ is: 'ready', value: 'one', trouble: expect.stringContaining('did not answer') });

    forgetReads();
    expect((await openAnew()).is).toBe('reading');
    act(() => tree!.update(<Card open />));
    await settle();
    expect((await openAnew()).is).toBe('ready');
    jest.setSystemTime(Date.now() + 121_000);
    expect((await openAnew()).is).toBe('reading');

    act(() => tree!.update(<Card open />));
    await settle();
    act(() => tree?.unmount());
    await setNetwork('mainnet');
    expect((await openAnew()).is).toBe('reading');
  });

  it('a question with a name is remembered by it, and never answered with what another one said', async () => {
    const answers: Record<string, Promise<string>> = { one: Promise.resolve('1'), two: Promise.resolve('2') };
    const reads = { one: () => answers.one, two: () => answers.two };
    const Asks = ({ of }: { of: 'one' | 'two' }) => {
      now = useRead(reads[of], { last: `test ${of}` });
      return null;
    };
    await show(<Asks of="one" />);
    act(() => tree!.update(<Asks of="two" />));
    expect(now.is).toBe('reading');
    await settle();
    expect(now).toMatchObject({ is: 'ready', value: '2' });
    act(() => tree!.update(<Asks of="one" />));
    expect(now).toMatchObject({ is: 'ready', value: '1' });

    answers.two = Promise.reject(new Error('Network request failed'));
    act(() => tree!.update(<Asks of="two" />));
    expect(now).toMatchObject({ is: 'ready', value: '2', trouble: null });
    await settle();
    expect(now).toMatchObject({ is: 'ready', value: '2', trouble: expect.stringContaining('did not answer') });
  });

  it('reads anew on the other network, and never shows what it read on the first', async () => {
    const read = jest.fn(async () => 'testnet money');
    await show(<Screen read={read} />);
    expect(now).toMatchObject({ value: 'testnet money' });
    const answers: ((value: string) => void)[] = [];
    read.mockImplementation(() => new Promise((resolve) => void answers.push(resolve)));
    await act(async () => void (await setNetwork('mainnet')));
    expect(now.is).toBe('reading');
    await act(async () => answers[0]('mainnet money'));
    expect(now).toMatchObject({ value: 'mainnet money' });
    // One that was overtaken by a change says nothing.
    read.mockRejectedValue(new NetworkMoved());
    await act(async () => now.again());
    await settle();
    expect(now).toMatchObject({ value: 'mainnet money', trouble: null });
  });
});

it('OnNetwork mounts a screen anew when the network changes', async () => {
  const mounted: string[] = [];
  function Inside({ name }: { name: string }) {
    const { doing, told } = useDoing<{ is: string }>();
    if (!mounted.includes(name)) mounted.push(name);
    return <Text onPress={() => told({ is: 'sending' })}>{`${name} ${doing?.is ?? 'nothing'}`}</Text>;
  }
  act(() => { tree = create(<OnNetwork>{(name) => <Inside name={name} />}</OnNetwork>); });
  const text = () => tree!.root.findByType(Text);
  act(() => text().props.onPress());
  expect(text().props.children).toBe('testnet sending');
  await act(async () => void (await setNetwork('mainnet')));
  expect(text().props.children).toBe('mainnet nothing');
  expect(mounted).toEqual(['testnet', 'mainnet']);
});

it('useDoing is busy from the button to the end', () => {
  let state: ReturnType<typeof useDoing<{ is: string }>>;
  function Screen() {
    state = useDoing();
    return null;
  }
  act(() => { tree = create(<Screen />); });
  expect(state!.busy).toBe(false);
  for (const [is, busy] of [['checking', true], ['passkey', true], ['sending', true], ['sent', false], ['unknown', false], ['waiting', true], ['refused', false]] as const) {
    act(() => state!.told({ is }));
    expect(state!.busy).toBe(busy);
  }
  act(() => state!.clear());
  expect(state!.doing).toBeNull();
});
