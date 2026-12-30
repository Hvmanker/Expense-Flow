import { describe, it, expect, vi, beforeEach } from 'vitest';
import { generateFingerprint } from '@expenseflow/parser-engine';

const mockExecuteSql = vi.fn();
const mockGetPendingQueue = vi.fn();
const mockMarkQueueItemsSynced = vi.fn();
const mockGetLastSyncTimestamp = vi.fn();
const mockSetLastSyncTimestamp = vi.fn();

vi.mock('../../db/client', () => ({
  executeSql: (...args: any[]) => mockExecuteSql(...args),
}));

vi.mock('../sync-queue-store', () => ({
  enqueueChange: vi.fn(async () => 'q-mock-1'),
  getPendingQueue: (...args: any[]) => mockGetPendingQueue(...args),
  markQueueItemsSynced: (...args: any[]) => mockMarkQueueItemsSynced(...args),
  getLastSyncTimestamp: (...args: any[]) => mockGetLastSyncTimestamp(...args),
  setLastSyncTimestamp: (...args: any[]) => mockSetLastSyncTimestamp(...args),
}));

import { insertCapturedSMSTransaction, confirmTransaction } from '../transaction-store';
import { MobileSyncClient } from '../sync-client';
import { enqueueChange } from '../sync-queue-store';

describe('Mobile Offline Sync Contract (G5)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockExecuteSql.mockResolvedValue([]);
  });

  it('uses shared generateFingerprint from @expenseflow/parser-engine when capturing SMS offline', async () => {
    const occurredAt = '2026-12-10T10:00:00.000Z';
    const expectedFp = generateFingerprint({
      amount: 450,
      merchant: 'STARBUCKS',
      reference: 'REF123',
      occurredAt,
      paymentMethod: 'UPI',
    });

    await insertCapturedSMSTransaction({
      amount: 450,
      merchant: 'STARBUCKS',
      bank: 'HDFC',
      paymentMethod: 'UPI',
      reference: 'REF123',
      occurredAt,
    });

    const insertCall = mockExecuteSql.mock.calls[0];
    expect(insertCall[1][1]).toBe(expectedFp);
    expect(vi.mocked(enqueueChange)).toHaveBeenCalledWith(
      'TRANSACTION',
      'CREATE',
      expect.stringMatching(/^tx-local-/),
      expect.objectContaining({ fingerprint: expectedFp })
    );
  });

  it('includes transaction fingerprint in offline UPDATE queue payload for local IDs', async () => {
    mockExecuteSql
      .mockResolvedValueOnce([]) // UPDATE transactions
      .mockResolvedValueOnce([{ fingerprint: 'sha256-fp-123' }]); // SELECT fingerprint

    await confirmTransaction('tx-local-99', 'Food & Dining', 'Lunch');

    expect(vi.mocked(enqueueChange)).toHaveBeenCalledWith(
      'TRANSACTION',
      'UPDATE',
      'tx-local-99',
      expect.objectContaining({
        status: 'CONFIRMED',
        category: 'Food & Dining',
        purpose: 'Lunch',
        fingerprint: 'sha256-fp-123',
      })
    );
  });

  it('surfaces push conflicts in SyncResult.errors instead of silently ignoring them', async () => {
    mockGetPendingQueue.mockResolvedValue([
      {
        queueId: 'q-conflict-1',
        entityId: 'tx-local-1',
        entityType: 'TRANSACTION',
        operation: 'UPDATE',
        payload: {},
        clientTimestamp: '2026-12-10T10:00:00.000Z',
      },
    ]);
    mockGetLastSyncTimestamp.mockResolvedValue('2026-12-10T09:00:00.000Z');

    const client = new MobileSyncClient('http://localhost:4000', 'jwt-token');
    (client as any).sdk = {
      pushSync: vi.fn().mockResolvedValue({
        syncedIds: [],
        conflicts: [{ queueId: 'q-conflict-1', error: 'Transaction not found' }],
      }),
      pullSync: vi.fn().mockResolvedValue({
        transactions: [],
        timestamp: '2026-12-10T10:05:00.000Z',
      }),
    };

    const result = await client.runSync();
    expect(mockMarkQueueItemsSynced).not.toHaveBeenCalled();
    expect(result.errors).toEqual([expect.stringContaining('q-conflict-1')]);
  });
});
