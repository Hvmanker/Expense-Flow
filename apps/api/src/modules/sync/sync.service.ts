import { TransactionModel } from '@expenseflow/database';
import { SyncQueueItem } from '@expenseflow/shared-types';
import { Types } from 'mongoose';

const ALLOWED_UPDATE_FIELDS = ['category', 'subcategory', 'purpose', 'notes', 'status'] as const;
const ALLOWED_CREATE_FIELDS = [
  'fingerprint', 'amount', 'currency', 'merchant', 'bank', 'paymentMethod',
  'accountMasked', 'reference', 'occurredAt', 'category', 'subcategory', 'purpose', 'notes', 'status'
] as const;

function pickAllowedFields(payload: Record<string, any>, allowedKeys: readonly string[]) {
  const result: Record<string, any> = {};
  if (!payload || typeof payload !== 'object') return result;
  for (const key of allowedKeys) {
    if (payload[key] !== undefined) {
      result[key] = payload[key];
    }
  }
  return result;
}

function resolveTransactionFilter(item: SyncQueueItem, userObjectId: Types.ObjectId): Record<string, any> | null {
  if (Types.ObjectId.isValid(item.entityId)) {
    return { _id: item.entityId, userId: userObjectId };
  }
  const fingerprint = item.payload?.fingerprint;
  if (typeof fingerprint === 'string' && fingerprint.length > 0) {
    return { fingerprint, userId: userObjectId };
  }
  return null;
}

export class SyncService {
  async processPushChanges(userId: string, changes: SyncQueueItem[]) {
    const syncedIds: string[] = [];
    const conflicts: any[] = [];
    const userObjectId = new Types.ObjectId(userId);

    for (const item of changes) {
      try {
        if (item.entityType === 'TRANSACTION') {
          if (item.operation === 'UPDATE') {
            const filter = resolveTransactionFilter(item, userObjectId);
            if (!filter) {
              conflicts.push({ queueId: item.queueId, error: 'Invalid transaction identifier and missing fingerprint' });
              continue;
            }
            const safePayload = pickAllowedFields(item.payload, ALLOWED_UPDATE_FIELDS);
            const updated = await TransactionModel.findOneAndUpdate(
              filter,
              {
                $set: {
                  ...safePayload,
                  syncStatus: 'SYNCED',
                  updatedAt: new Date(),
                },
              }
            );
            if (!updated) {
              conflicts.push({ queueId: item.queueId, error: 'Transaction not found' });
              continue;
            }
            syncedIds.push(item.queueId);
          } else if (item.operation === 'CREATE') {
            const safePayload = pickAllowedFields(item.payload, ALLOWED_CREATE_FIELDS);
            try {
              await TransactionModel.create({
                ...safePayload,
                userId: userObjectId,
                syncStatus: 'SYNCED',
                createdAt: new Date(),
                updatedAt: new Date(),
              });
              syncedIds.push(item.queueId);
            } catch (createErr: any) {
              if (createErr?.code === 11000) {
                syncedIds.push(item.queueId);
              } else {
                throw createErr;
              }
            }
          } else if (item.operation === 'DELETE') {
            const filter = resolveTransactionFilter(item, userObjectId);
            if (!filter) {
              conflicts.push({ queueId: item.queueId, error: 'Invalid transaction identifier and missing fingerprint' });
              continue;
            }
            const deleted = await TransactionModel.findOneAndUpdate(
              filter,
              { $set: { status: 'ARCHIVED', syncStatus: 'SYNCED' } }
            );
            if (!deleted) {
              conflicts.push({ queueId: item.queueId, error: 'Transaction not found' });
              continue;
            }
            syncedIds.push(item.queueId);
          }
        }
      } catch (err: any) {
        conflicts.push({ queueId: item.queueId, error: err.message });
      }
    }

    return { syncedIds, conflicts };
  }

  async getPullDeltas(userId: string, lastSyncTimestamp: string) {
    const userObjectId = new Types.ObjectId(userId);
    const filter: any = { userId: userObjectId };

    if (lastSyncTimestamp) {
      filter.updatedAt = { $gt: new Date(lastSyncTimestamp) };
    }

    const transactions = await TransactionModel.find(filter).lean();
    return {
      transactions: transactions.map((t) => ({
        id: t._id.toString(),
        userId: t.userId.toString(),
        fingerprint: t.fingerprint,
        amount: t.amount,
        currency: t.currency,
        merchant: t.merchant,
        bank: t.bank,
        paymentMethod: t.paymentMethod,
        category: t.category,
        purpose: t.purpose,
        notes: t.notes,
        status: t.status,
        syncStatus: 'SYNCED',
        occurredAt: t.occurredAt.toISOString(),
        createdAt: t.createdAt.toISOString(),
        updatedAt: t.updatedAt.toISOString(),
      })),
      serverTimestamp: new Date().toISOString(),
    };
  }

  async getSyncStatus(userId: string) {
    const userObjectId = new Types.ObjectId(userId);
    const count = await TransactionModel.countDocuments({ userId: userObjectId });
    return {
      serverTimestamp: new Date().toISOString(),
      totalTransactions: count,
      lastSyncStatus: 'HEALTHY',
    };
  }
}
