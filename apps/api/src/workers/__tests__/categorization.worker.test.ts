import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  isTerminalFailure,
  processCategorizationJob,
  handleCategorizationFailure,
} from '../categorization.worker.js';
import * as transactionQueueModule from '../../queues/transaction.queue.js';
import { CATEGORIZATION_MAX_ATTEMPTS } from '../../queues/transaction.queue.js';
import { env } from '../../config/env.js';
import { TransactionModel, MerchantModel } from '@expenseflow/database';

describe('BullMQ Categorization Worker', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('should process job and apply heuristic fallback when Ollama is unreachable', async () => {
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('connect ECONNREFUSED 127.0.0.1:11434'));

    const mockJob = {
      data: {
        transactionId: '507f1f77bcf86cd799439011',
        userId: '507f191e810c19729de860ea',
        rawSMS: 'Sent Rs. 450.00 from HDFC Bank to starbucks@upi',
        merchant: 'STARBUCKS COFFEE',
        amount: 450,
        paymentMethod: 'UPI',
        bank: 'HDFC',
      },
    } as any;

    const findByIdAndUpdateSpy = vi
      .spyOn(TransactionModel, 'findByIdAndUpdate')
      .mockResolvedValue({} as any);

    const findOneAndUpdateSpy = vi
      .spyOn(MerchantModel, 'findOneAndUpdate')
      .mockResolvedValue({} as any);

    await processCategorizationJob(mockJob);

    expect(findByIdAndUpdateSpy).toHaveBeenCalledTimes(1);
    const updatePayload = findByIdAndUpdateSpy.mock.calls[0][1] as any;
    expect(updatePayload.$set.category).toBe('Food & Dining');
    expect(updatePayload.$set.aiConfidence).toBeGreaterThanOrEqual(0.8);

    expect(findOneAndUpdateSpy).toHaveBeenCalledTimes(1);
  });

  it('should apply canonical heuristic fallback when Ollama returns a non-OK HTTP status', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue({
      ok: false,
      status: 404,
      json: async () => ({ error: 'model not found' }),
    } as any);

    const mockJob = {
      data: {
        transactionId: '507f1f77bcf86cd799439012',
        userId: '507f191e810c19729de860ea',
        rawSMS: 'Sent Rs. 450.00 from HDFC Bank to starbucks@upi',
        merchant: 'STARBUCKS COFFEE',
        amount: 450,
        paymentMethod: 'UPI',
        bank: 'HDFC',
      },
    } as any;

    const findByIdAndUpdateSpy = vi
      .spyOn(TransactionModel, 'findByIdAndUpdate')
      .mockResolvedValue({} as any);
    const findOneAndUpdateSpy = vi
      .spyOn(MerchantModel, 'findOneAndUpdate')
      .mockResolvedValue({} as any);

    await processCategorizationJob(mockJob);

    expect(findByIdAndUpdateSpy).toHaveBeenCalledTimes(1);
    const updatePayload = findByIdAndUpdateSpy.mock.calls[0][1] as any;
    expect(updatePayload.$set.category).toBe('Food & Dining');
    expect(updatePayload.$set.aiConfidence).toBeGreaterThanOrEqual(0.8);
    expect(findOneAndUpdateSpy).toHaveBeenCalledTimes(1);
  });

  it('should fall back to Miscellaneous for an unknown merchant when Ollama is unreachable', async () => {
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('connect ECONNREFUSED 127.0.0.1:11434'));

    const mockJob = {
      data: {
        transactionId: '507f1f77bcf86cd799439013',
        userId: '507f191e810c19729de860ea',
        rawSMS: 'Paid Rs. 120.00 to LOCAL CORNER STORE XYZ',
        merchant: 'LOCAL CORNER STORE XYZ',
        amount: 120,
        paymentMethod: 'UPI',
        bank: 'HDFC',
      },
    } as any;

    const findByIdAndUpdateSpy = vi
      .spyOn(TransactionModel, 'findByIdAndUpdate')
      .mockResolvedValue({} as any);
    const findOneAndUpdateSpy = vi
      .spyOn(MerchantModel, 'findOneAndUpdate')
      .mockResolvedValue({} as any);

    await processCategorizationJob(mockJob);

    expect(findByIdAndUpdateSpy).toHaveBeenCalledTimes(1);
    const updatePayload = findByIdAndUpdateSpy.mock.calls[0][1] as any;
    expect(updatePayload.$set.category).toBe('Miscellaneous');
    expect(updatePayload.$set.aiConfidence).toBe(0.85);
    expect(findOneAndUpdateSpy).toHaveBeenCalledTimes(1);
  });

  it('should classify failures as terminal only after the configured retry budget', () => {
    expect(isTerminalFailure({
      attemptsMade: CATEGORIZATION_MAX_ATTEMPTS - 1,
      opts: { attempts: CATEGORIZATION_MAX_ATTEMPTS },
    } as any)).toBe(false);
    expect(isTerminalFailure({
      attemptsMade: CATEGORIZATION_MAX_ATTEMPTS,
      opts: { attempts: CATEGORIZATION_MAX_ATTEMPTS },
    } as any)).toBe(true);
  });

  it('should preserve username, password, db, and TLS in getRedisConnectionOptions', () => {
    const getRedisConnectionOptions = (transactionQueueModule as any).getRedisConnectionOptions;
    expect(typeof getRedisConnectionOptions).toBe('function');
    expect(getRedisConnectionOptions('rediss://alice:s3cr3t@redis.example.com:6380/2')).toMatchObject({
      host: 'redis.example.com',
      port: 6380,
      username: 'alice',
      password: 's3cr3t',
      db: 2,
      tls: {},
      maxRetriesPerRequest: null,
    });
  });

  it('should enqueue terminal failures to DLQ and post alert webhook, while skipping DLQ for non-terminal retries', async () => {
    const dlqAdd = vi.fn().mockResolvedValue({ id: 'dlq-1' });
    vi.spyOn(transactionQueueModule, 'getCategorizationDeadLetterQueue').mockReturnValue({
      add: dlqAdd,
    } as any);
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue({ ok: true, status: 200 } as any);
    const prevWebhook = env.QUEUE_ALERT_WEBHOOK_URL;
    env.QUEUE_ALERT_WEBHOOK_URL = 'https://alerts.example.com/hook';

    try {
      await handleCategorizationFailure(
        {
          id: 'job-retry-1',
          attemptsMade: 1,
          opts: { attempts: CATEGORIZATION_MAX_ATTEMPTS },
          data: {
            transactionId: 'tx-1',
            userId: 'u-1',
            rawSMS: 'sms',
            merchant: 'SWIGGY',
            amount: 100,
            paymentMethod: 'UPI',
            bank: 'HDFC',
          },
        } as any,
        new Error('transient error')
      );
      expect(dlqAdd).not.toHaveBeenCalled();

      await handleCategorizationFailure(
        {
          id: 'job-term-1',
          attemptsMade: CATEGORIZATION_MAX_ATTEMPTS,
          opts: { attempts: CATEGORIZATION_MAX_ATTEMPTS },
          data: {
            transactionId: 'tx-1',
            userId: 'u-1',
            rawSMS: 'sms',
            merchant: 'SWIGGY',
            amount: 100,
            paymentMethod: 'UPI',
            bank: 'HDFC',
          },
        } as any,
        new Error('terminal db outage')
      );

      expect(dlqAdd).toHaveBeenCalledTimes(1);
      expect(dlqAdd.mock.calls[0][0]).toBe('terminal-failure');
      expect(dlqAdd.mock.calls[0][1]).toMatchObject({
        originalJobId: 'job-term-1',
        transactionId: 'tx-1',
        failedReason: 'terminal db outage',
      });
      expect(fetchSpy).toHaveBeenCalledWith(
        'https://alerts.example.com/hook',
        expect.objectContaining({ method: 'POST' })
      );
    } finally {
      env.QUEUE_ALERT_WEBHOOK_URL = prevWebhook;
    }
  });

  it('should replay DLQ jobs onto primary queue and skip jobs missing originalData', async () => {
    const replayFn = (transactionQueueModule as any).replayCategorizationDeadLetterJobs;
    expect(typeof replayFn).toBe('function');

    const removeValid = vi.fn().mockResolvedValue(undefined);
    const removeInvalid = vi.fn().mockResolvedValue(undefined);
    const dlq = {
      getJobs: vi.fn().mockResolvedValue([
        {
          id: 'dlq-valid',
          data: {
            originalData: {
              transactionId: 'tx-replay-1',
              userId: 'u-1',
              rawSMS: 'sms',
              merchant: 'ZOMATO',
              amount: 250,
              paymentMethod: 'UPI',
              bank: 'ICICI',
            },
          },
          remove: removeValid,
        },
        {
          id: 'dlq-invalid',
          data: {},
          remove: removeInvalid,
        },
      ]),
    };

    const primaryAdd = vi.fn().mockResolvedValue({ id: 'cat-tx-replay-1' });
    const summary = await replayFn(10, {
      dlq,
      primaryQueue: { add: primaryAdd },
    });
    expect(primaryAdd).toHaveBeenCalledTimes(1);
    expect(removeValid).toHaveBeenCalledTimes(1);
    expect(removeInvalid).not.toHaveBeenCalled();
    expect(summary).toEqual({ replayedCount: 1, skippedCount: 1 });
  });
});
