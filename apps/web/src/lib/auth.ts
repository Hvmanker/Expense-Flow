import { ExpenseFlowSDK } from '@expenseflow/sdk';
import {
  SyncOperation,
  SyncQueueItem,
  TransactionDTO,
  TransactionStatus,
  UserDTO,
} from '@expenseflow/shared-types';

export const WEB_SESSION_STORAGE_KEY = 'expenseflow_web_session';
export const DEFAULT_CURRENCY = 'INR';

export function resolveDisplayCurrency(sessionCurrency?: string, transactionCurrency?: string): string {
  const txCurrency = typeof transactionCurrency === 'string' ? transactionCurrency.trim().toUpperCase() : '';
  if (txCurrency) {
    return txCurrency;
  }
  const userCurrency = typeof sessionCurrency === 'string' ? sessionCurrency.trim().toUpperCase() : '';
  if (userCurrency) {
    return userCurrency;
  }
  return DEFAULT_CURRENCY;
}

export function formatCurrencyAmount(
  amount: number,
  sessionCurrency?: string,
  transactionCurrency?: string
): string {
  const safeAmount = typeof amount === 'number' && Number.isFinite(amount) ? amount : 0;
  const currencyCode = resolveDisplayCurrency(sessionCurrency, transactionCurrency);
  try {
    return new Intl.NumberFormat(undefined, {
      style: 'currency',
      currency: currencyCode,
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(safeAmount);
  } catch {
    return `${currencyCode} ${safeAmount.toLocaleString(undefined, {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    })}`;
  }
}

export type WebUser = Pick<UserDTO, 'id' | 'email'> & Partial<Pick<UserDTO, 'name' | 'currency'>>;

export interface WebAuthSession {
  token: string;
  user: WebUser;
}

export interface AnalyticsSummary {
  totalSpend: number;
  confirmedCount: number;
  pendingCount: number;
  avgConfidence: number;
}

export interface SyncHealthStatus {
  serverTimestamp: string;
  totalTransactions: number;
  lastSyncStatus: string;
}

export interface RegisterDeviceTokenRequest {
  deviceToken: string;
  deviceName?: string;
}

export interface RegisterDeviceTokenResponse {
  success: boolean;
  deviceToken: string;
}

export type PendingTransaction = TransactionDTO & {
  status: Extract<TransactionStatus, 'PENDING_APPROVAL'>;
};

export interface InboxPullResult {
  transactions: TransactionDTO[];
  pendingTransactions: PendingTransaction[];
  timestamp: string;
}

export interface SyncConflictItem {
  queueId?: string;
  error?: string;
}

export interface InboxPushResult {
  synced: boolean;
  queueId: string;
  syncedIds: string[];
  conflicts: SyncConflictItem[];
  error?: string;
}

export interface EditableTransactionFields {
  status?: TransactionStatus;
  category?: string;
  subcategory?: string;
  purpose?: string;
  notes?: string;
}

const BACKEND_ALLOWED_UPDATE_FIELDS = ['category', 'subcategory', 'purpose', 'notes', 'status'] as const;

export function buildTransactionUpdatePayload(
  transaction: Pick<TransactionDTO, 'fingerprint'>,
  updates: EditableTransactionFields & Record<string, any>
): Record<string, any> {
  const payload: Record<string, any> = {};
  for (const key of BACKEND_ALLOWED_UPDATE_FIELDS) {
    const value = updates[key];
    if (value === undefined) continue;
    if (key === 'status') {
      payload[key] = value;
    } else if (typeof value === 'string') {
      const trimmed = value.trim();
      if (trimmed.length > 0) {
        payload[key] = trimmed;
      }
    }
  }
  if (typeof transaction.fingerprint === 'string' && transaction.fingerprint.length > 0) {
    payload.fingerprint = transaction.fingerprint;
  }
  return payload;
}

export function extractPendingTransactions(transactions: TransactionDTO[]): PendingTransaction[] {
  return transactions
    .filter((tx): tx is PendingTransaction => tx.status === 'PENDING_APPROVAL')
    .sort((a, b) => {
      const timeA = Date.parse(a.occurredAt || '') || 0;
      const timeB = Date.parse(b.occurredAt || '') || 0;
      return timeB - timeA;
    });
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export function resolveApiBaseUrl(rawUrl?: string): string {
  const candidate = (rawUrl ?? process.env.NEXT_PUBLIC_API_URL ?? '').trim();
  if (!candidate) {
    return 'http://localhost:4000';
  }
  return candidate.replace(/\/api\/v1\/?$/, '').replace(/\/+$/, '');
}

function getDefaultStorage(): StorageLike | null {
  if (typeof window === 'undefined' || !window.localStorage) {
    return null;
  }
  return window.localStorage;
}

export function loadWebSession(storage: StorageLike | null = getDefaultStorage()): WebAuthSession | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(WEB_SESSION_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<WebAuthSession>;
    if (!parsed || typeof parsed.token !== 'string' || !parsed.user?.email) {
      return null;
    }
    return { token: parsed.token, user: parsed.user };
  } catch {
    return null;
  }
}

export function saveWebSession(
  session: WebAuthSession,
  storage: StorageLike | null = getDefaultStorage()
): void {
  if (!storage) return;
  storage.setItem(WEB_SESSION_STORAGE_KEY, JSON.stringify(session));
}

export function clearWebSession(storage: StorageLike | null = getDefaultStorage()): void {
  if (!storage) return;
  storage.removeItem(WEB_SESSION_STORAGE_KEY);
}

export function createWebAuthClient(rawBaseUrl?: string) {
  const baseUrl = resolveApiBaseUrl(rawBaseUrl);
  const sdk = new ExpenseFlowSDK({ baseUrl });

  async function fetchAuthorizedJson<T>(
    path: string,
    token: string,
    fallbackError: string,
    init?: RequestInit
  ): Promise<T> {
    const trimmedToken = token.trim();
    if (!trimmedToken) {
      throw new Error('UNAUTHORIZED');
    }

    const headers: Record<string, string> = {
      ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
      ...((init?.headers as Record<string, string> | undefined) ?? {}),
      Authorization: `Bearer ${trimmedToken}`,
    };

    const res = await fetch(`${baseUrl}${path}`, {
      ...init,
      headers,
    });

    if (res.status === 401) {
      throw new Error('UNAUTHORIZED');
    }

    const json: any = await res.json();
    if (!res.ok || !json.success) {
      throw new Error(json.error || fallbackError);
    }

    return json as T;
  }

  async function executeSyncPush(
    token: string,
    transactionId: string,
    operation: SyncOperation,
    payload: Record<string, any>,
    customQueueId?: string
  ): Promise<InboxPushResult> {
    const trimmedToken = token.trim();
    if (!trimmedToken) {
      throw new Error('UNAUTHORIZED');
    }

    const queueId =
      customQueueId ||
      (typeof globalThis.crypto?.randomUUID === 'function'
        ? globalThis.crypto.randomUUID()
        : `web-${transactionId}-${Date.now()}`);

    const change: SyncQueueItem = {
      queueId,
      entityId: transactionId,
      entityType: 'TRANSACTION',
      operation,
      payload,
      clientTimestamp: new Date().toISOString(),
    };

    sdk.setAuthToken(trimmedToken);
    let pushed: { syncedIds: string[]; conflicts: any[] };
    try {
      pushed = await sdk.pushSync([change]);
    } catch (err: any) {
      const message = typeof err?.message === 'string' ? err.message : '';
      if (/unauthoriz|invalid or expired access token|authentication required/i.test(message)) {
        throw new Error('UNAUTHORIZED');
      }
      throw new Error(message || 'Failed to push transaction update');
    }

    const syncedIds = Array.isArray(pushed?.syncedIds) ? pushed.syncedIds : [];
    const conflicts = Array.isArray(pushed?.conflicts) ? (pushed.conflicts as SyncConflictItem[]) : [];
    const matchingConflict = conflicts.find((c) => !c?.queueId || c.queueId === queueId);
    const synced = syncedIds.includes(queueId) && !matchingConflict;

    return {
      synced,
      queueId,
      syncedIds,
      conflicts,
      error: synced
        ? undefined
        : matchingConflict?.error || 'Server did not confirm transaction update in syncedIds',
    };
  }

  return {
    baseUrl,

    async requestOtp(email: string) {
      const normalized = email.trim();
      if (!normalized) {
        throw new Error('Please enter a valid email address');
      }
      return sdk.sendMagicLink(normalized);
    },

    async verifyCode(email: string, code: string): Promise<WebAuthSession> {
      const result = await sdk.verifyMagicLink(email.trim(), code.trim());
      if (!result.token || !result.user) {
        throw new Error('Authentication response missing session token');
      }
      return { token: result.token, user: result.user };
    },

    async fetchAnalyticsSummary(token: string): Promise<AnalyticsSummary> {
      const json = await fetchAuthorizedJson<{ data: AnalyticsSummary }>(
        '/api/v1/analytics/summary',
        token,
        'Failed to load analytics summary'
      );
      return json.data;
    },

    async fetchSyncStatus(token: string): Promise<SyncHealthStatus> {
      const json = await fetchAuthorizedJson<SyncHealthStatus>(
        '/api/v1/sync/status',
        token,
        'Failed to load sync status'
      );
      return {
        serverTimestamp: typeof json.serverTimestamp === 'string' ? json.serverTimestamp : '',
        totalTransactions: Number(json.totalTransactions ?? 0),
        lastSyncStatus: typeof json.lastSyncStatus === 'string' ? json.lastSyncStatus : 'UNKNOWN',
      };
    },

    async registerDeviceToken(
      token: string,
      payload: RegisterDeviceTokenRequest
    ): Promise<RegisterDeviceTokenResponse> {
      const trimmedToken = token.trim();
      if (!trimmedToken) {
        throw new Error('UNAUTHORIZED');
      }

      const deviceToken = payload.deviceToken.trim();
      if (deviceToken.length < 8 || deviceToken.length > 256) {
        throw new Error('Device token must be between 8 and 256 characters');
      }

      const trimmedName = typeof payload.deviceName === 'string' ? payload.deviceName.trim() : '';
      if (trimmedName.length > 100) {
        throw new Error('Device name must be at most 100 characters');
      }

      const requestBody: RegisterDeviceTokenRequest = trimmedName
        ? { deviceToken, deviceName: trimmedName }
        : { deviceToken };

      const json = await fetchAuthorizedJson<RegisterDeviceTokenResponse>(
        '/api/v1/auth/device-token',
        trimmedToken,
        'Failed to register device token',
        {
          method: 'POST',
          body: JSON.stringify(requestBody),
        }
      );

      if (typeof json.deviceToken !== 'string' || !json.deviceToken) {
        throw new Error('Device token response missing deviceToken');
      }

      return {
        success: Boolean(json.success),
        deviceToken: json.deviceToken,
      };
    },

    async pullInbox(token: string, lastSyncTimestamp?: string): Promise<InboxPullResult> {
      const trimmedToken = token.trim();
      if (!trimmedToken) {
        throw new Error('UNAUTHORIZED');
      }

      sdk.setAuthToken(trimmedToken);
      let pulled: { transactions: any[]; timestamp: string };
      try {
        pulled = await sdk.pullSync(lastSyncTimestamp);
      } catch (err: any) {
        const message = typeof err?.message === 'string' ? err.message : '';
        if (/unauthoriz|invalid or expired access token|authentication required/i.test(message)) {
          throw new Error('UNAUTHORIZED');
        }
        throw new Error(message || 'Failed to pull inbox transactions');
      }

      const transactions = Array.isArray(pulled?.transactions)
        ? (pulled.transactions as TransactionDTO[])
        : [];
      const timestamp = typeof pulled?.timestamp === 'string' ? pulled.timestamp : '';

      return {
        transactions,
        pendingTransactions: extractPendingTransactions(transactions),
        timestamp,
      };
    },

    async pushTransactionUpdate(
      token: string,
      transaction: Pick<TransactionDTO, 'id' | 'fingerprint'>,
      updates: EditableTransactionFields & Record<string, any>,
      customQueueId?: string
    ): Promise<InboxPushResult> {
      return executeSyncPush(
        token,
        transaction.id,
        'UPDATE',
        buildTransactionUpdatePayload(transaction, updates),
        customQueueId
      );
    },

    async archiveTransaction(
      token: string,
      transaction: Pick<TransactionDTO, 'id' | 'fingerprint'>,
      customQueueId?: string
    ): Promise<InboxPushResult> {
      const payload =
        typeof transaction.fingerprint === 'string' && transaction.fingerprint.length > 0
          ? { fingerprint: transaction.fingerprint }
          : {};
      return executeSyncPush(token, transaction.id, 'DELETE', payload, customQueueId);
    },

    async pushTransactionStatus(
      token: string,
      transaction: Pick<TransactionDTO, 'id' | 'fingerprint'>,
      status: Extract<TransactionStatus, 'CONFIRMED' | 'IGNORED'>,
      customQueueId?: string
    ): Promise<InboxPushResult> {
      return this.pushTransactionUpdate(token, transaction, { status }, customQueueId);
    },
  };
}
