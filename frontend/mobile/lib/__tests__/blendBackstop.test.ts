/**
 * Blend backstop withdrawal queue presentation unit tests.
 *
 * Covers:
 * - Queued state, matured state (with and without an expiration timestamp),
 *   and cancellation state transitions
 * - Contract-derived queue duration (`deriveQueueDaysFromExpiration`) with no
 *   hardcoded V1/V2 table
 * - Strict stroops amount formatting (never prints "0" for unparseable input)
 * - Exact 7-decimal fixed-point `PoolMetadata.backstopRate` formatting (no scale guessing)
 * - Contract-read facts only (no unverified claims about interest accrual,
 *   unconditional cancellation, or emissions exclusion)
 * - Error propagation on failed reads (never disguised as "no position")
 * - Maturity notification scheduling, cancellation, and no eager Android
 *   channel registration during app startup
 */

import AsyncStorage from '@react-native-async-storage/async-storage';
import { Platform } from 'react-native';

import {
  applyWithdrawalCancellation,
  BACKSTOP_CANCEL_COPY,
  BACKSTOP_RATE_SCALE,
  backstopExitTerms,
  deriveQueueDaysFromExpiration,
  describeQueuedContractFacts,
  formatAvailableDate,
  formatBackstopAmount,
  formatBackstopRate,
  formatMaturedDate,
  formatPoolStatus,
  getQueueStatus,
  loadBackstopPosition,
  type BackstopPosition,
} from '../blendBackstop';
import {
  BACKSTOP_NOTIFICATION_ROUTE,
  cancelBackstopMaturityNotification,
  configureNotificationChannel,
  scheduleBackstopMaturityNotification,
} from '../notifications';

const mockMetaLoad = jest.fn();
const mockBackstopPoolV2Load = jest.fn();
const mockBackstopUserLoad = jest.fn();

jest.mock('@blend-capital/blend-sdk', () => ({
  PoolMetadata: { load: (...args: unknown[]) => mockMetaLoad(...args) },
  BackstopPoolV2: { load: (...args: unknown[]) => mockBackstopPoolV2Load(...args) },
  BackstopPoolUser: { load: (...args: unknown[]) => mockBackstopUserLoad(...args) },
}));

const mockScheduleNotification = jest.fn();
const mockCancelScheduledNotification = jest.fn();
const mockSetNotificationChannel = jest.fn();

jest.mock('expo-notifications', () => ({
  AndroidImportance: { HIGH: 4 },
  AndroidNotificationVisibility: { PRIVATE: 0 },
  SchedulableTriggerInputTypes: { DATE: 'date', TIME_INTERVAL: 'timeInterval' },
  scheduleNotificationAsync: (...args: unknown[]) => mockScheduleNotification(...args),
  cancelScheduledNotificationAsync: (...args: unknown[]) => mockCancelScheduledNotification(...args),
  setNotificationChannelAsync: (...args: unknown[]) => mockSetNotificationChannel(...args),
  getLastNotificationResponseAsync: jest.fn(),
  addNotificationResponseReceivedListener: jest.fn(),
}));

const NOV_2_2026 = Math.floor(Date.UTC(2026, 10, 2, 12, 0, 0) / 1_000);
const NOV_19_2026 = Math.floor(Date.UTC(2026, 10, 19, 12, 0, 0) / 1_000);
const DEC_20_2026 = Math.floor(Date.UTC(2026, 11, 20, 12, 0, 0) / 1_000);
const JAN_6_2027 = Math.floor(Date.UTC(2027, 0, 6, 12, 0, 0) / 1_000);

describe('blendBackstop', () => {
  beforeEach(async () => {
    mockMetaLoad.mockReset();
    mockBackstopPoolV2Load.mockReset();
    mockBackstopUserLoad.mockReset();
    mockScheduleNotification.mockReset();
    mockCancelScheduledNotification.mockReset().mockResolvedValue(undefined);
    mockSetNotificationChannel.mockReset().mockResolvedValue(undefined);
    await AsyncStorage.clear();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('queue timing and absolute date formatting', () => {
    it('derives queue duration from contract expiration timestamps rather than a table', () => {
      expect(deriveQueueDaysFromExpiration(NOV_19_2026, NOV_2_2026)).toBe(17);
      expect(deriveQueueDaysFromExpiration(NOV_2_2026 + 21 * 86_400, NOV_2_2026)).toBe(21);
      expect(deriveQueueDaysFromExpiration(NOV_2_2026, NOV_19_2026)).toBeNull();
      expect(deriveQueueDaysFromExpiration(Number.NaN, NOV_2_2026)).toBeNull();
    });

    it('formats a queued withdrawal as an absolute date, never a day count', () => {
      const label = formatAvailableDate(NOV_19_2026, NOV_2_2026);
      expect(label).toBe('Available 19 November');
      expect(label.toLowerCase()).not.toContain('days');
      expect(label.toLowerCase()).not.toContain('remaining');
    });

    it('includes the year when the maturity date crosses into the next year', () => {
      expect(formatAvailableDate(JAN_6_2027, DEC_20_2026)).toBe('Available 6 January 2027');
    });

    it('formats a matured withdrawal with an absolute date', () => {
      expect(formatMaturedDate(NOV_19_2026, NOV_19_2026 + 3_600)).toBe('Available since 19 November');
    });

    it('distinguishes queued vs matured states including undated unlocked balances', () => {
      expect(getQueueStatus({ availableAt: NOV_19_2026 }, NOV_2_2026)).toBe('queued');
      expect(getQueueStatus({ availableAt: NOV_19_2026 }, NOV_19_2026 - 1)).toBe('queued');
      expect(getQueueStatus({ availableAt: NOV_19_2026 }, NOV_19_2026)).toBe('matured');
      expect(getQueueStatus({ availableAt: NOV_19_2026 }, NOV_19_2026 + 86_400)).toBe('matured');
      expect(getQueueStatus({ availableAt: null }, NOV_2_2026)).toBe('matured');
    });
  });

  describe('amount, rate, and status formatting', () => {
    it('formats valid stroops strings without printing 0 for unparseable inputs', () => {
      expect(formatBackstopAmount('0')).toBe('0');
      expect(formatBackstopAmount('1250000000')).toBe('125');
      expect(formatBackstopAmount('123456789012')).toBe('12,345.6789');
      expect(formatBackstopAmount('')).toBeNull();
      expect(formatBackstopAmount('NaN')).toBeNull();
      expect(formatBackstopAmount('-100')).toBeNull();
      expect(formatBackstopAmount('12.34')).toBeNull();
    });

    it('always divides PoolMetadata.backstopRate by 1e7 without guessing scale', () => {
      expect(BACKSTOP_RATE_SCALE).toBe(10_000_000);
      expect(formatBackstopRate(0)).toBe('0%');
      expect(formatBackstopRate(1)).toBe('0.00001%');
      expect(formatBackstopRate(1_000_000)).toBe('10%');
      expect(formatBackstopRate(1_500_000)).toBe('15%');
      expect(formatBackstopRate(10_000_000)).toBe('100%');
      // Rejects floats (unscaled guesses), negatives, and out-of-range values.
      expect(formatBackstopRate(0.15)).toBeNull();
      expect(formatBackstopRate(-1)).toBeNull();
      expect(formatBackstopRate(10_000_001)).toBeNull();
      expect(formatBackstopRate(Number.NaN)).toBeNull();
    });

    it('maps Blend PoolMetadata.status codes to their contract status names', () => {
      expect(formatPoolStatus(0)).toBe('active');
      expect(formatPoolStatus(1)).toBe('active');
      expect(formatPoolStatus(2)).toBe('on-ice');
      expect(formatPoolStatus(3)).toBe('on-ice');
      expect(formatPoolStatus(4)).toBe('frozen');
      expect(formatPoolStatus(5)).toBe('frozen');
      expect(formatPoolStatus(-1)).toBeNull();
    });
  });

  describe('exit terms and contract-read queued facts', () => {
    it('states only the protocol queue without asserting unverified cancellation or emissions claims', () => {
      const known = backstopExitTerms(17);
      const combined = `${known.heading} ${known.summary}`;
      expect(combined).toContain('17 days');
      expect(combined).toContain('Blend backstop contract');
      expect(combined.toLowerCase()).not.toContain('locked savings');
      expect(combined.toLowerCase()).not.toContain('at any time');
      expect(combined.toLowerCase()).not.toContain('emissions');

      const unknown = backstopExitTerms(null);
      expect(unknown.heading).toBe('Protocol withdrawal queue');
      expect(unknown.summary).not.toContain('17 days');
      expect(unknown.summary).not.toContain('21 days');
    });

    it('reports only fields actually read from the contract and never speculates on interest accrual', () => {
      expect(describeQueuedContractFacts(undefined)).toEqual([]);
      expect(describeQueuedContractFacts({})).toEqual([]);

      const activeFacts = describeQueuedContractFacts({
        emissionsActive: true,
        poolBackstopRate: 1_000_000,
        poolStatus: 0,
      });
      expect(activeFacts).toEqual([
        'Backstop emissions are active on this pool.',
        'Pool status: active.',
        'Pool backstop rate: 10%.',
      ]);

      const onIceFacts = describeQueuedContractFacts({
        emissionsActive: false,
        poolBackstopRate: 0,
        poolStatus: 2,
      });
      expect(onIceFacts).toEqual([
        'Backstop emissions are not active on this pool.',
        'Pool status: on-ice.',
        'Pool backstop rate: 0%.',
      ]);
      expect(onIceFacts.join(' ').toLowerCase()).not.toContain('accruing');
    });

    it('frames cancellation as reversible without unverified promises', () => {
      expect(BACKSTOP_CANCEL_COPY.actionLabel.toLowerCase()).toContain('cancel');
      expect(BACKSTOP_CANCEL_COPY.helper.toLowerCase()).toContain('returns');
    });
  });

  describe('applyWithdrawalCancellation', () => {
    const basePosition: BackstopPosition = {
      poolId: 'CPOOL1',
      poolName: 'Fixed',
      backstopId: 'CBACKSTOP1',
      shares: '100000000',
      tokens: '120000000',
      contractFacts: { emissionsActive: true, poolBackstopRate: 1_000_000, poolStatus: 0 },
      queuedWithdrawals: [
        {
          id: 'CPOOL1:1795089600:0',
          poolId: 'CPOOL1',
          poolName: 'Fixed',
          backstopId: 'CBACKSTOP1',
          shares: '50000000',
          tokens: '60000000',
          availableAt: NOV_19_2026,
        },
      ],
    };

    it('returns cancelled shares and tokens to the active position and clears the queue entry', () => {
      const next = applyWithdrawalCancellation(basePosition, 'CPOOL1:1795089600:0');
      expect(next.shares).toBe('150000000');
      expect(next.tokens).toBe('180000000');
      expect(next.queuedWithdrawals).toEqual([]);
    });

    it('is a no-op when the withdrawal id does not exist', () => {
      const next = applyWithdrawalCancellation(basePosition, 'missing');
      expect(next).toEqual(basePosition);
    });
  });

  describe('loadBackstopPosition', () => {
    it('reads Q4W.exp with timestamp=0 so matured entries keep their real expiration date', async () => {
      mockMetaLoad.mockResolvedValue({
        name: 'Fixed',
        backstop: 'CBACKSTOP1',
        backstopRate: 1_000_000,
        status: 2,
      });
      mockBackstopPoolV2Load.mockResolvedValue({
        emissions: {},
        sharesToBackstopTokens: (shares: bigint) => shares * 2n,
      });
      mockBackstopUserLoad.mockResolvedValue({
        balance: {
          shares: 100n,
          unlockedQ4W: 0n,
          q4w: [
            { amount: 40n, exp: BigInt(NOV_2_2026) },
            { amount: 50n, exp: BigInt(NOV_19_2026) },
          ],
        },
      });

      const position = await loadBackstopPosition('CPOOL1', 'GUSER');

      expect(mockBackstopUserLoad).toHaveBeenCalledWith(
        expect.anything(),
        'CBACKSTOP1',
        'CPOOL1',
        'GUSER',
        0,
      );
      expect(position).not.toBeNull();
      expect(position?.shares).toBe('100');
      expect(position?.tokens).toBe('200');
      expect(position?.contractFacts).toEqual({
        emissionsActive: true,
        poolBackstopRate: 1_000_000,
        poolStatus: 2,
      });
      expect(position?.queuedWithdrawals).toHaveLength(2);
      expect(position?.queuedWithdrawals[0].availableAt).toBe(NOV_2_2026);
      expect(position?.queuedWithdrawals[1].availableAt).toBe(NOV_19_2026);
    });

    it('never invents a date when an aggregate unlockedQ4W entry has no exp', async () => {
      mockMetaLoad.mockResolvedValue({
        name: 'Fixed',
        backstop: 'CBACKSTOP1',
        backstopRate: 1_000_000,
        status: 0,
      });
      mockBackstopPoolV2Load.mockResolvedValue({
        emissions: undefined,
        sharesToBackstopTokens: (shares: bigint) => shares,
      });
      mockBackstopUserLoad.mockResolvedValue({
        balance: {
          shares: 0n,
          unlockedQ4W: 40n,
          q4w: [],
        },
      });

      const position = await loadBackstopPosition('CPOOL1', 'GUSER');
      expect(position?.queuedWithdrawals).toHaveLength(1);
      expect(position?.queuedWithdrawals[0].availableAt).toBeNull();
      expect(getQueueStatus(position!.queuedWithdrawals[0], NOV_19_2026)).toBe('matured');
    });

    it('propagates RPC/contract errors instead of returning null as "no position"', async () => {
      mockMetaLoad.mockRejectedValue(new Error('rpc down'));

      await expect(loadBackstopPosition('CPOOL1', 'GUSER')).rejects.toThrow('rpc down');
    });

    it('propagates BackstopPoolV2 load errors instead of silently falling back to another version', async () => {
      mockMetaLoad.mockResolvedValue({
        name: 'Fixed',
        backstop: 'CBACKSTOP1',
        backstopRate: 1_000_000,
        status: 0,
      });
      mockBackstopPoolV2Load.mockRejectedValue(new Error('transient network blip'));
      mockBackstopUserLoad.mockResolvedValue({
        balance: { shares: 0n, unlockedQ4W: 0n, q4w: [] },
      });

      await expect(loadBackstopPosition('CPOOL1', 'GUSER')).rejects.toThrow('transient network blip');
    });
  });

  describe('maturity notifications', () => {
    it('does not register a backstop Android channel at startup before a screen uses it', async () => {
      const originalOs = Platform.OS;
      Object.defineProperty(Platform, 'OS', { value: 'android', configurable: true });
      try {
        await configureNotificationChannel();
        const channelIds = mockSetNotificationChannel.mock.calls.map((call) => call[0]);
        expect(channelIds).toEqual(['transfers']);
        expect(channelIds).not.toContain('backstop');
      } finally {
        Object.defineProperty(Platform, 'OS', { value: originalOs, configurable: true });
      }
    });

    it('schedules a maturity notification at the exact contract availableAt timestamp and routes to Earn', async () => {
      mockScheduleNotification.mockResolvedValue('notif-123');

      const id = await scheduleBackstopMaturityNotification({
        poolId: 'CPOOL1',
        poolName: 'Fixed',
        availableAt: NOV_19_2026,
        nowSeconds: NOV_2_2026,
      });

      expect(id).toBe('notif-123');
      expect(mockScheduleNotification).toHaveBeenCalledTimes(1);
      const call = mockScheduleNotification.mock.calls[0][0];
      expect(call.content.data.route).toBe(BACKSTOP_NOTIFICATION_ROUTE);
      expect(call.content.data.type).toBe('backstop-matured');
      expect(call.trigger.date).toEqual(new Date(NOV_19_2026 * 1_000));
    });

    it('does not schedule a notification for an already matured withdrawal', async () => {
      const id = await scheduleBackstopMaturityNotification({
        poolId: 'CPOOL1',
        poolName: 'Fixed',
        availableAt: NOV_2_2026,
        nowSeconds: NOV_19_2026,
      });

      expect(id).toBeNull();
      expect(mockScheduleNotification).not.toHaveBeenCalled();
    });

    it('cancels the scheduled maturity notification when the withdrawal is cancelled', async () => {
      mockScheduleNotification.mockResolvedValue('notif-456');

      await scheduleBackstopMaturityNotification({
        poolId: 'CPOOL1',
        poolName: 'Fixed',
        availableAt: NOV_19_2026,
        nowSeconds: NOV_2_2026,
      });

      await cancelBackstopMaturityNotification('CPOOL1', NOV_19_2026);

      expect(mockCancelScheduledNotification).toHaveBeenCalledWith('notif-456');
    });
  });
});
