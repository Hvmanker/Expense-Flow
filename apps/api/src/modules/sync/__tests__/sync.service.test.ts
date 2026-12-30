import { describe, it, expect, vi, beforeEach } from 'vitest';
import { SyncService } from '../sync.service.js';
import { TransactionModel } from '@expenseflow/database';
import { SyncQueueItem } from '@expenseflow/shared-types';

describe('SyncService - Mass-Assignment and Allowlist Security', () => {
  let syncService: SyncService;
  const mockUserId = '507f1f77bcf86cd799439011';

  beforeEach(() => {
    syncService = new SyncService();
    vi.restoreAllMocks();
  });

  it('should only update allowlisted fields (category, purpose, notes, status) and discard unauthorized fields', async () => {
    const findOneAndUpdateSpy = vi.spyOn(TransactionModel, 'findOneAndUpdate').mockResolvedValue({} as any);

    const changes: SyncQueueItem[] = [
      {
        queueId: 'q-update-1',
        entityId: '507f1f77bcf86cd799439012',
        entityType: 'TRANSACTION',
        operation: 'UPDATE',
        clientTimestamp: new Date().toISOString(),
        payload: {
          category: 'Food & Dining',
          purpose: 'Team Dinner',
          notes: 'Dinner at Olive',
          // Unauthorized fields that MUST NOT be updated via sync
          userId: 'attacker-user-id',
          _id: 'malicious-id',
          amount: 0.01,
          fingerprint: 'tampered-fingerprint',
          merchant: 'Malicious Merchant',
        },
      },
    ];

    const result = await syncService.processPushChanges(mockUserId, changes);

    expect(result.syncedIds).toEqual(['q-update-1']);
    expect(result.conflicts).toHaveLength(0);

    expect(findOneAndUpdateSpy).toHaveBeenCalledTimes(1);
    const updateCallArgs = findOneAndUpdateSpy.mock.calls[0];

    // Filter must scope by authenticated userId
    expect(updateCallArgs[0]).toEqual({
      _id: '507f1f77bcf86cd799439012',
      userId: expect.anything(),
    });

    const updateDoc = updateCallArgs[1] as any;
    expect(updateDoc.$set.category).toBe('Food & Dining');
    expect(updateDoc.$set.purpose).toBe('Team Dinner');
    expect(updateDoc.$set.notes).toBe('Dinner at Olive');
    expect(updateDoc.$set.syncStatus).toBe('SYNCED');

    // Assert unauthorized fields are stripped and never passed to $set
    expect(updateDoc.$set.userId).toBeUndefined();
    expect(updateDoc.$set._id).toBeUndefined();
    expect(updateDoc.$set.amount).toBeUndefined();
    expect(updateDoc.$set.fingerprint).toBeUndefined();
    expect(updateDoc.$set.merchant).toBeUndefined();
  });

  it('should only set allowlisted fields on transaction CREATE operations and enforce authenticated userId', async () => {
    const createSpy = vi.spyOn(TransactionModel, 'create').mockResolvedValue({} as any);

    const changes: SyncQueueItem[] = [
      {
        queueId: 'q-create-1',
        entityId: 'local-temp-id',
        entityType: 'TRANSACTION',
        operation: 'CREATE',
        clientTimestamp: new Date().toISOString(),
        payload: {
          fingerprint: 'valid-fp-123',
          amount: 500,
          currency: 'INR',
          merchant: 'Starbucks',
          bank: 'HDFC',
          paymentMethod: 'UPI',
          occurredAt: new Date().toISOString(),
          // Attempted identity spoofing
          userId: 'spoofed-user-id',
        },
      },
    ];

    const result = await syncService.processPushChanges(mockUserId, changes);

    expect(result.syncedIds).toEqual(['q-create-1']);
    expect(createSpy).toHaveBeenCalledTimes(1);

    const createCallArgs = createSpy.mock.calls[0][0] as any;
    expect(createCallArgs.amount).toBe(500);
    expect(createCallArgs.merchant).toBe('Starbucks');
    expect(createCallArgs.currency).toBe('INR');

    // userId must be the authenticated userObjectId, NOT the client-provided spoofed-user-id
    expect(createCallArgs.userId.toString()).toBe(mockUserId);
  });

  it('should resolve local-id UPDATE by fingerprint without ObjectId CastError and report missing docs as conflicts', async () => {
    const findOneAndUpdateSpy = vi
      .spyOn(TransactionModel, 'findOneAndUpdate')
      .mockResolvedValueOnce({ _id: '507f1f77bcf86cd799439012' } as any)
      .mockResolvedValueOnce(null as any);

    const changes: SyncQueueItem[] = [
      {
        queueId: 'q-local-update-1',
        entityId: 'tx-local-1730000000-42',
        entityType: 'TRANSACTION',
        operation: 'UPDATE',
        clientTimestamp: new Date().toISOString(),
        payload: {
          fingerprint: 'sha256-fp-local-1',
          status: 'CONFIRMED',
          category: 'Food & Dining',
        },
      },
      {
        queueId: 'q-missing-update-2',
        entityId: '507f1f77bcf86cd799439099',
        entityType: 'TRANSACTION',
        operation: 'UPDATE',
        clientTimestamp: new Date().toISOString(),
        payload: {
          status: 'CONFIRMED',
        },
      },
    ];

    const result = await syncService.processPushChanges(mockUserId, changes);

    expect(result.syncedIds).toEqual(['q-local-update-1']);
    expect(result.conflicts).toHaveLength(1);
    expect(result.conflicts[0].queueId).toBe('q-missing-update-2');
    expect(findOneAndUpdateSpy.mock.calls[0][0]).toEqual({
      fingerprint: 'sha256-fp-local-1',
      userId: expect.anything(),
    });
  });

  it('should treat duplicate-fingerprint CREATE (E11000) as idempotent success and include ARCHIVED in schema enum', async () => {
    const dupErr = Object.assign(new Error('E11000 duplicate key error'), { code: 11000 });
    vi.spyOn(TransactionModel, 'create').mockRejectedValueOnce(dupErr);

    const statusEnum = (TransactionModel.schema.path('status') as any)?.enumValues ?? [];
    expect(statusEnum).toContain('ARCHIVED');

    const result = await syncService.processPushChanges(mockUserId, [
      {
        queueId: 'q-dup-create-1',
        entityId: 'tx-local-dup',
        entityType: 'TRANSACTION',
        operation: 'CREATE',
        clientTimestamp: new Date().toISOString(),
        payload: {
          fingerprint: 'existing-fp-1',
          amount: 250,
          merchant: 'Zomato',
          bank: 'HDFC',
          paymentMethod: 'UPI',
          occurredAt: new Date().toISOString(),
        },
      },
    ]);

    expect(result.syncedIds).toEqual(['q-dup-create-1']);
    expect(result.conflicts).toHaveLength(0);
  });

  it('should scope fingerprint-based UPDATE and DELETE to authenticated userId and conflict when owned by another user', async () => {
    const otherUserId = '507f1f77bcf86cd799439099';
    const findOneAndUpdateSpy = vi
      .spyOn(TransactionModel, 'findOneAndUpdate')
      .mockResolvedValue(null as any);

    const result = await syncService.processPushChanges(mockUserId, [
      {
        queueId: 'q-cross-user-update',
        entityId: 'tx-local-other-user',
        entityType: 'TRANSACTION',
        operation: 'UPDATE',
        clientTimestamp: new Date().toISOString(),
        payload: {
          fingerprint: 'other-users-fp',
          userId: otherUserId,
          status: 'CONFIRMED',
        },
      },
      {
        queueId: 'q-cross-user-delete',
        entityId: 'tx-local-other-user',
        entityType: 'TRANSACTION',
        operation: 'DELETE',
        clientTimestamp: new Date().toISOString(),
        payload: {
          fingerprint: 'other-users-fp',
        },
      },
    ]);

    expect(result.syncedIds).toEqual([]);
    expect(result.conflicts).toHaveLength(2);
    expect(findOneAndUpdateSpy).toHaveBeenCalledTimes(2);
    for (const call of findOneAndUpdateSpy.mock.calls) {
      expect((call[0] as any).fingerprint).toBe('other-users-fp');
      expect((call[0] as any).userId.toString()).toBe(mockUserId);
    }
  });

  it('should record non-11000 CREATE errors in conflicts without swallowing them', async () => {
    const validationErr = Object.assign(new Error('Transaction validation failed'), { code: 12345 });
    vi.spyOn(TransactionModel, 'create').mockRejectedValueOnce(validationErr);

    const result = await syncService.processPushChanges(mockUserId, [
      {
        queueId: 'q-bad-create-1',
        entityId: 'tx-local-bad',
        entityType: 'TRANSACTION',
        operation: 'CREATE',
        clientTimestamp: new Date().toISOString(),
        payload: {
          fingerprint: 'bad-fp-1',
          amount: -10,
          merchant: 'Bad',
          bank: 'HDFC',
          paymentMethod: 'UPI',
          occurredAt: new Date().toISOString(),
        },
      },
    ]);

    expect(result.syncedIds).toEqual([]);
    expect(result.conflicts).toEqual([
      { queueId: 'q-bad-create-1', error: 'Transaction validation failed' },
    ]);
  });
});
