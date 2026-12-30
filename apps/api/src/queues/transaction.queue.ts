import { Queue } from 'bullmq';
import { logger } from '@expenseflow/logger';
import { env } from '../config/env.js';

export const TRANSACTION_CATEGORIZATION_QUEUE = 'transaction-categorization';
export const TRANSACTION_CATEGORIZATION_DLQ = 'transaction-categorization-dlq';
export const CATEGORIZATION_MAX_ATTEMPTS = 5;

export interface CategorizationJobData {
  transactionId: string;
  userId: string;
  rawSMS: string;
  merchant: string;
  amount: number;
  paymentMethod: string;
  bank: string;
}

let categorizationQueue: Queue<CategorizationJobData> | null = null;
let categorizationDeadLetterQueue: Queue | null = null;

export function getRedisConnectionOptions(redisUrl: string = env.REDIS_URL) {
  const url = new URL(redisUrl);
  const dbPath = url.pathname.replace(/^\//, '');
  const parsedDb = dbPath ? Number(dbPath) : undefined;
  return {
    host: url.hostname || 'localhost',
    port: parseInt(url.port || '6379', 10),
    ...(url.username ? { username: decodeURIComponent(url.username) } : {}),
    ...(url.password ? { password: decodeURIComponent(url.password) } : {}),
    ...(Number.isInteger(parsedDb) ? { db: parsedDb } : {}),
    ...(url.protocol === 'rediss:' ? { tls: {} } : {}),
    maxRetriesPerRequest: null,
  };
}

export function getTransactionQueue(): Queue<CategorizationJobData> {
  if (!categorizationQueue) {
    categorizationQueue = new Queue<CategorizationJobData>(TRANSACTION_CATEGORIZATION_QUEUE, {
      connection: getRedisConnectionOptions(),
      defaultJobOptions: {
        attempts: CATEGORIZATION_MAX_ATTEMPTS,
        backoff: {
          type: 'exponential',
          delay: 2000,
        },
        removeOnComplete: 1000,
        removeOnFail: 5000,
      },
    });

    categorizationQueue.on('error', (err) => {
      logger.warn({ err: err.message }, 'Transaction queue warning');
    });
  }

  return categorizationQueue;
}

export function getCategorizationDeadLetterQueue(): Queue {
  if (!categorizationDeadLetterQueue) {
    categorizationDeadLetterQueue = new Queue(TRANSACTION_CATEGORIZATION_DLQ, {
      connection: getRedisConnectionOptions(),
      defaultJobOptions: {
        removeOnComplete: 1000,
        removeOnFail: false,
      },
    });
  }
  return categorizationDeadLetterQueue;
}

export async function enqueueCategorization(data: CategorizationJobData): Promise<string | undefined> {
  try {
    const queue = getTransactionQueue();
    const job = await queue.add('categorize', data, {
      jobId: `cat-${data.transactionId}`,
    });
    logger.info({ jobId: job.id, transactionId: data.transactionId }, 'Enqueued transaction categorization job');
    return job.id;
  } catch (err: any) {
    logger.warn({ err: err.message, transactionId: data.transactionId }, 'Failed to enqueue categorization job (continuing with offline fallback)');
    return undefined;
  }
}

export async function replayCategorizationDeadLetterJobs(
  limit = 50,
  queues?: {
    dlq?: Pick<Queue, 'getJobs'>;
    primaryQueue?: Pick<Queue<CategorizationJobData>, 'add'>;
  }
): Promise<{ replayedCount: number; skippedCount: number }> {
  const dlq = queues?.dlq ?? getCategorizationDeadLetterQueue();
  const primaryQueue = queues?.primaryQueue ?? getTransactionQueue();
  const jobs = await dlq.getJobs(['wait', 'delayed', 'completed', 'failed'], 0, Math.max(0, limit - 1));

  let replayedCount = 0;
  let skippedCount = 0;

  for (const dlqJob of jobs) {
    const originalData = (dlqJob.data as { originalData?: CategorizationJobData } | undefined)?.originalData;
    if (!originalData?.transactionId) {
      skippedCount += 1;
      continue;
    }

    await primaryQueue.add('categorize', originalData, {
      jobId: `cat-replay-${originalData.transactionId}-${Date.now()}`,
    });
    await dlqJob.remove();
    replayedCount += 1;
  }

  return { replayedCount, skippedCount };
}

export async function closeTransactionQueue(): Promise<void> {
  if (categorizationQueue) {
    await categorizationQueue.close();
    categorizationQueue = null;
  }
  if (categorizationDeadLetterQueue) {
    await categorizationDeadLetterQueue.close();
    categorizationDeadLetterQueue = null;
  }
}
