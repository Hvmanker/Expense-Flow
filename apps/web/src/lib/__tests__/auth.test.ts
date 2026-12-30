import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import {
  resolveApiBaseUrl,
  createWebAuthClient,
  buildTransactionUpdatePayload,
  formatCurrencyAmount,
  loadWebSession,
  saveWebSession,
  clearWebSession,
  WEB_SESSION_STORAGE_KEY,
} from '../auth';

describe('Web Auth & Session Flow (G4)', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('normalizes NEXT_PUBLIC_API_URL with /api/v1 suffix and falls back to localhost:4000', () => {
    expect(resolveApiBaseUrl('http://localhost:4000/api/v1')).toBe('http://localhost:4000');
    expect(resolveApiBaseUrl('https://api.expenseflow.ai/api/v1/')).toBe('https://api.expenseflow.ai');
    expect(resolveApiBaseUrl('https://api.expenseflow.ai/')).toBe('https://api.expenseflow.ai');
    expect(resolveApiBaseUrl('')).toBe('http://localhost:4000');
    expect(resolveApiBaseUrl(undefined)).toBe('http://localhost:4000');
  });

  it('uses /api/v1/auth/magic-link/send and /verify instead of legacy /login', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ success: true, message: 'Verification code sent to your email', devOtp: '123456' }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          success: true,
          token: 'jwt-session-token',
          user: { id: 'u1', email: 'alice@example.com', name: 'alice', currency: 'INR' },
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          data: { totalSpend: 1500, confirmedCount: 3, pendingCount: 1, avgConfidence: 96 },
        }),
      });

    globalThis.fetch = fetchMock as any;

    const client = createWebAuthClient('http://localhost:4000/api/v1');
    const sendRes = await client.requestOtp('alice@example.com');
    expect(sendRes.success).toBe(true);
    expect(fetchMock.mock.calls[0][0]).toBe('http://localhost:4000/api/v1/auth/magic-link/send');

    const verifyRes = await client.verifyCode('alice@example.com', '123456');
    expect(verifyRes.token).toBe('jwt-session-token');
    expect(fetchMock.mock.calls[1][0]).toBe('http://localhost:4000/api/v1/auth/magic-link/verify');

    const summary = await client.fetchAnalyticsSummary(verifyRes.token);
    expect(summary).toEqual({ totalSpend: 1500, confirmedCount: 3, pendingCount: 1, avgConfidence: 96 });
    expect(fetchMock.mock.calls[2][0]).toBe('http://localhost:4000/api/v1/analytics/summary');
    expect(fetchMock.mock.calls[2][1]?.headers).toMatchObject({
      Authorization: 'Bearer jwt-session-token',
    });
  });

  it('throws UNAUTHORIZED on 401 analytics responses so stale sessions are cleared', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 401,
      json: async () => ({ success: false, error: 'Unauthorized' }),
    }) as any;

    const client = createWebAuthClient('http://localhost:4000');
    await expect(client.fetchAnalyticsSummary('expired-token')).rejects.toThrow('UNAUTHORIZED');
  });

  it('persists, loads, and clears web session safely', () => {
    const store = new Map<string, string>();
    const storage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v);
      },
      removeItem: (k: string) => {
        store.delete(k);
      },
    };

    const session = { token: 'tok-1', user: { id: 'u1', email: 'alice@example.com' } };
    saveWebSession(session, storage);
    expect(loadWebSession(storage)).toEqual(session);

    store.set(WEB_SESSION_STORAGE_KEY, '{invalid-json');
    expect(loadWebSession(storage)).toBeNull();

    clearWebSession(storage);
    expect(loadWebSession(storage)).toBeNull();
  });

  it('removes hardcoded /api/v1/auth/login and user email from page.tsx and exposes /auth/verify route', () => {
    const appDir = path.resolve(__dirname, '../../app');
    const pageSource = readFileSync(path.join(appDir, 'page.tsx'), 'utf8');
    expect(pageSource).not.toContain('/api/v1/auth/login');
    expect(pageSource).not.toContain('himank@expenseflow.ai');
    expect(existsSync(path.join(appDir, 'auth/verify/page.tsx'))).toBe(true);
    expect(pageSource).toContain('pendingTransactions.length');
    expect(pageSource).toContain('Pending Approval Inbox');
  });

  it('pulls Inbox via sdk.pullSync, consumes timestamp, and filters PENDING_APPROVAL sorted newest first', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        success: true,
        serverTimestamp: '2026-12-10T12:00:00.000Z',
        transactions: [
          {
            id: 'tx-old',
            userId: 'u1',
            fingerprint: 'fp-old',
            amount: 250,
            currency: 'INR',
            merchant: 'Swiggy',
            bank: 'HDFC',
            paymentMethod: 'UPI',
            occurredAt: '2026-12-09T10:00:00.000Z',
            timezone: 'Asia/Kolkata',
            tags: [],
            status: 'PENDING_APPROVAL',
            syncStatus: 'SYNCED',
            createdAt: '2026-12-09T10:00:00.000Z',
            updatedAt: '2026-12-09T10:00:00.000Z',
          },
          {
            id: 'tx-confirmed',
            userId: 'u1',
            fingerprint: 'fp-conf',
            amount: 500,
            currency: 'INR',
            merchant: 'Uber',
            bank: 'ICICI',
            paymentMethod: 'CREDIT_CARD',
            occurredAt: '2026-12-10T11:30:00.000Z',
            timezone: 'Asia/Kolkata',
            tags: [],
            status: 'CONFIRMED',
            syncStatus: 'SYNCED',
            createdAt: '2026-12-10T11:30:00.000Z',
            updatedAt: '2026-12-10T11:30:00.000Z',
          },
          {
            id: 'tx-new',
            userId: 'u1',
            fingerprint: 'fp-new',
            amount: 1200,
            currency: 'INR',
            merchant: 'Amazon',
            bank: 'HDFC',
            paymentMethod: 'UPI',
            occurredAt: '2026-12-10T11:45:00.000Z',
            timezone: 'Asia/Kolkata',
            tags: [],
            status: 'PENDING_APPROVAL',
            syncStatus: 'SYNCED',
            createdAt: '2026-12-10T11:45:00.000Z',
            updatedAt: '2026-12-10T11:45:00.000Z',
          },
        ],
      }),
    });
    globalThis.fetch = fetchMock as any;

    const client = createWebAuthClient('http://localhost:4000/api/v1');
    const result = await client.pullInbox('jwt-token', '2026-12-01T00:00:00.000Z');

    expect(fetchMock.mock.calls[0][0]).toBe('http://localhost:4000/api/v1/sync/pull');
    expect(fetchMock.mock.calls[0][1]?.headers).toMatchObject({
      Authorization: 'Bearer jwt-token',
    });
    expect(result.timestamp).toBe('2026-12-10T12:00:00.000Z');
    expect(result.transactions).toHaveLength(3);
    expect(result.pendingTransactions.map((t) => t.id)).toEqual(['tx-new', 'tx-old']);
  });

  it('handles empty pullSync transactions list', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        success: true,
        serverTimestamp: '2026-12-10T12:05:00.000Z',
        transactions: [],
      }),
    }) as any;

    const client = createWebAuthClient('http://localhost:4000');
    const result = await client.pullInbox('jwt-token');
    expect(result.transactions).toEqual([]);
    expect(result.pendingTransactions).toEqual([]);
    expect(result.timestamp).toBe('2026-12-10T12:05:00.000Z');
  });

  it('throws UNAUTHORIZED when token is missing or sync/pull returns 401', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: false,
      status: 401,
      json: async () => ({ success: false, error: 'Unauthorized: Invalid or expired access token' }),
    });
    globalThis.fetch = fetchMock as any;

    const client = createWebAuthClient('http://localhost:4000');
    await expect(client.pullInbox('   ')).rejects.toThrow('UNAUTHORIZED');
    expect(fetchMock).not.toHaveBeenCalled();

    await expect(client.pullInbox('expired-jwt')).rejects.toThrow('UNAUTHORIZED');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('propagates network errors during pullInbox cleanly', async () => {
    globalThis.fetch = vi.fn().mockRejectedValue(new TypeError('Failed to fetch')) as any;

    const client = createWebAuthClient('http://localhost:4000');
    await expect(client.pullInbox('jwt-token')).rejects.toThrow('Failed to fetch');
  });

  it('pushes confirmed status change via sdk.pushSync and verifies syncedIds', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        success: true,
        syncedIds: ['q-confirm-1'],
        conflicts: [],
      }),
    });
    globalThis.fetch = fetchMock as any;

    const client = createWebAuthClient('http://localhost:4000/api/v1');
    const res = await client.pushTransactionStatus(
      'jwt-token',
      { id: 'tx-1', fingerprint: 'fp-1' },
      'CONFIRMED',
      'q-confirm-1'
    );

    expect(fetchMock.mock.calls[0][0]).toBe('http://localhost:4000/api/v1/sync/push');
    expect(fetchMock.mock.calls[0][1]?.headers).toMatchObject({
      Authorization: 'Bearer jwt-token',
    });
    const body = JSON.parse(String(fetchMock.mock.calls[0][1]?.body));
    expect(body.changes[0]).toMatchObject({
      queueId: 'q-confirm-1',
      entityId: 'tx-1',
      entityType: 'TRANSACTION',
      operation: 'UPDATE',
      payload: { status: 'CONFIRMED', fingerprint: 'fp-1' },
    });
    expect(res).toEqual({
      synced: true,
      queueId: 'q-confirm-1',
      syncedIds: ['q-confirm-1'],
      conflicts: [],
      error: undefined,
    });
  });

  it('reports pushSync conflicts or missing syncedIds without falsely marking synced', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        success: true,
        syncedIds: [],
        conflicts: [{ queueId: 'q-ignore-1', error: 'Transaction not found' }],
      }),
    }) as any;

    const client = createWebAuthClient('http://localhost:4000');
    const res = await client.pushTransactionStatus(
      'jwt-token',
      { id: 'tx-missing', fingerprint: 'fp-missing' },
      'IGNORED',
      'q-ignore-1'
    );

    expect(res.synced).toBe(false);
    expect(res.syncedIds).toEqual([]);
    expect(res.conflicts).toEqual([{ queueId: 'q-ignore-1', error: 'Transaction not found' }]);
    expect(res.error).toBe('Transaction not found');
  });

  it('throws UNAUTHORIZED when token is missing or sync/push returns 401', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: false,
      status: 401,
      json: async () => ({ success: false, error: 'Unauthorized: Invalid or expired access token' }),
    });
    globalThis.fetch = fetchMock as any;

    const client = createWebAuthClient('http://localhost:4000');
    await expect(
      client.pushTransactionStatus('', { id: 'tx-1', fingerprint: 'fp-1' }, 'CONFIRMED', 'q-1')
    ).rejects.toThrow('UNAUTHORIZED');
    expect(fetchMock).not.toHaveBeenCalled();

    await expect(
      client.pushTransactionStatus('expired-jwt', { id: 'tx-1', fingerprint: 'fp-1' }, 'CONFIRMED', 'q-1')
    ).rejects.toThrow('UNAUTHORIZED');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('propagates network errors during pushTransactionStatus cleanly', async () => {
    globalThis.fetch = vi.fn().mockRejectedValue(new TypeError('Network unreachable')) as any;

    const client = createWebAuthClient('http://localhost:4000');
    await expect(
      client.pushTransactionStatus('jwt-token', { id: 'tx-1', fingerprint: 'fp-1' }, 'IGNORED', 'q-net-1')
    ).rejects.toThrow('Network unreachable');
  });

  it('renders Approve and Ignore controls gated on syncedIds confirmation in page.tsx', () => {
    const appDir = path.resolve(__dirname, '../../app');
    const pageSource = readFileSync(path.join(appDir, 'page.tsx'), 'utf8');
    expect(pageSource).toContain('Approve');
    expect(pageSource).toContain('Ignore');
    expect(pageSource).toContain('result.syncedIds.includes(result.queueId)');
    expect(pageSource).toContain('rowErrors[tx.id]');
  });

  it('allowlists only backend-accepted fields in buildTransactionUpdatePayload', () => {
    const payload = buildTransactionUpdatePayload(
      { fingerprint: 'fp-123' },
      {
        category: ' Food & Dining ',
        subcategory: '  Restaurants ',
        purpose: ' Client lunch ',
        notes: '  Paid via UPI ',
        status: 'CONFIRMED',
        amount: 999999,
        merchant: 'HackedMerchant',
        userId: 'other-user',
        syncStatus: 'SYNCED',
      }
    );

    expect(payload).toEqual({
      category: 'Food & Dining',
      subcategory: 'Restaurants',
      purpose: 'Client lunch',
      notes: 'Paid via UPI',
      status: 'CONFIRMED',
      fingerprint: 'fp-123',
    });
    expect(payload).not.toHaveProperty('amount');
    expect(payload).not.toHaveProperty('merchant');
    expect(payload).not.toHaveProperty('userId');
    expect(payload).not.toHaveProperty('syncStatus');
  });

  it('pushes edited category, purpose, and notes as CONFIRMED via sdk.pushSync (payload shape and confirmed)', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({
        success: true,
        syncedIds: ['q-edit-ok'],
        conflicts: [],
      }),
    });
    globalThis.fetch = fetchMock as any;

    const client = createWebAuthClient('http://localhost:4000/api/v1');
    const okRes = await client.pushTransactionUpdate(
      'jwt-token',
      { id: 'tx-edit-1', fingerprint: 'fp-edit-1' },
      {
        category: 'Travel',
        purpose: 'Airport cab',
        notes: 'Reimbursable',
        status: 'CONFIRMED',
        amount: 42,
      } as any,
      'q-edit-ok'
    );

    const sentBody = JSON.parse(String(fetchMock.mock.calls[0][1]?.body));
    expect(sentBody.changes[0]).toMatchObject({
      queueId: 'q-edit-ok',
      entityId: 'tx-edit-1',
      entityType: 'TRANSACTION',
      operation: 'UPDATE',
      payload: {
        category: 'Travel',
        purpose: 'Airport cab',
        notes: 'Reimbursable',
        status: 'CONFIRMED',
        fingerprint: 'fp-edit-1',
      },
    });
    expect(sentBody.changes[0].payload).not.toHaveProperty('amount');
    expect(okRes.synced).toBe(true);
    expect(okRes.syncedIds).toEqual(['q-edit-ok']);
  });

  it('returns conflict error without falsely marking synced when edit save conflicts', async () => {
    globalThis.fetch = vi.fn().mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({
        success: true,
        syncedIds: [],
        conflicts: [{ queueId: 'q-edit-conflict', error: 'Transaction not found' }],
      }),
    }) as any;

    const client = createWebAuthClient('http://localhost:4000/api/v1');
    const conflictRes = await client.pushTransactionUpdate(
      'jwt-token',
      { id: 'tx-edit-1', fingerprint: 'fp-edit-1' },
      { category: 'Travel', purpose: 'Airport cab', status: 'CONFIRMED' },
      'q-edit-conflict'
    );
    expect(conflictRes.synced).toBe(false);
    expect(conflictRes.syncedIds).toEqual([]);
    expect(conflictRes.conflicts).toEqual([{ queueId: 'q-edit-conflict', error: 'Transaction not found' }]);
    expect(conflictRes.error).toBe('Transaction not found');
  });

  it('throws UNAUTHORIZED when edit save receives 401 or missing token', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce({
      ok: false,
      status: 401,
      json: async () => ({
        success: false,
        error: 'Unauthorized: Invalid or expired access token',
      }),
    });
    globalThis.fetch = fetchMock as any;

    const client = createWebAuthClient('http://localhost:4000/api/v1');
    await expect(
      client.pushTransactionUpdate(
        '  ',
        { id: 'tx-edit-1', fingerprint: 'fp-edit-1' },
        { category: 'Travel', status: 'CONFIRMED' },
        'q-edit-empty'
      )
    ).rejects.toThrow('UNAUTHORIZED');
    expect(fetchMock).not.toHaveBeenCalled();

    await expect(
      client.pushTransactionUpdate(
        'expired-jwt',
        { id: 'tx-edit-1', fingerprint: 'fp-edit-1' },
        { category: 'Travel', status: 'CONFIRMED' },
        'q-edit-401'
      )
    ).rejects.toThrow('UNAUTHORIZED');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('propagates network failure cleanly when edit save fetch rejects', async () => {
    globalThis.fetch = vi.fn().mockRejectedValueOnce(new TypeError('Network timeout during save')) as any;

    const client = createWebAuthClient('http://localhost:4000/api/v1');
    await expect(
      client.pushTransactionUpdate(
        'jwt-token',
        { id: 'tx-edit-1', fingerprint: 'fp-edit-1' },
        { category: 'Travel', notes: 'Taxi', status: 'CONFIRMED' },
        'q-edit-net'
      )
    ).rejects.toThrow('Network timeout during save');
  });

  it('renders Edit controls prefilled with AI category/purpose, CONFIRMED save, and kept row with rowError on conflict', () => {
    const appDir = path.resolve(__dirname, '../../app');
    const pageSource = readFileSync(path.join(appDir, 'page.tsx'), 'utf8');
    expect(pageSource).toContain('handleStartEdit');
    expect(pageSource).toContain('tx.category || tx.aiSuggestion?.category');
    expect(pageSource).toContain('tx.purpose || tx.aiSuggestion?.purpose');
    expect(pageSource).toContain('Save & Approve');
    expect(pageSource).toContain("status: 'CONFIRMED'");
    expect(pageSource).toMatch(/if \(result\.synced && result\.syncedIds\.includes\(result\.queueId\)\)[\s\S]*setPendingTransactions\([\s\S]*else \{[\s\S]*setRowErrors/);
  });

  it('fetches sync status via /api/v1/sync/status and returns SyncHealthStatus fields', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({
        success: true,
        serverTimestamp: '2026-12-10T14:00:00.000Z',
        totalTransactions: 42,
        lastSyncStatus: 'HEALTHY',
      }),
    });
    globalThis.fetch = fetchMock as any;

    const client = createWebAuthClient('http://localhost:4000/api/v1');
    const status = await client.fetchSyncStatus('jwt-token');

    expect(fetchMock.mock.calls[0][0]).toBe('http://localhost:4000/api/v1/sync/status');
    expect(fetchMock.mock.calls[0][1]?.headers).toMatchObject({
      Authorization: 'Bearer jwt-token',
    });
    expect(status).toEqual({
      serverTimestamp: '2026-12-10T14:00:00.000Z',
      totalTransactions: 42,
      lastSyncStatus: 'HEALTHY',
    });
  });

  it('throws UNAUTHORIZED when sync/status receives 401 or missing token', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce({
      ok: false,
      status: 401,
      json: async () => ({
        success: false,
        error: 'Unauthorized: Invalid or expired access token',
      }),
    });
    globalThis.fetch = fetchMock as any;

    const client = createWebAuthClient('http://localhost:4000');
    await expect(client.fetchSyncStatus('   ')).rejects.toThrow('UNAUTHORIZED');
    expect(fetchMock).not.toHaveBeenCalled();

    await expect(client.fetchSyncStatus('expired-jwt')).rejects.toThrow('UNAUTHORIZED');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('propagates network errors when fetchSyncStatus fails', async () => {
    globalThis.fetch = vi.fn().mockRejectedValueOnce(new TypeError('Sync status connection refused')) as any;

    const client = createWebAuthClient('http://localhost:4000');
    await expect(client.fetchSyncStatus('jwt-token')).rejects.toThrow('Sync status connection refused');
  });

  it('renders non-blocking sync health banner states (healthy, error, signed-out) in page.tsx', () => {
    const appDir = path.resolve(__dirname, '../../app');
    const pageSource = readFileSync(path.join(appDir, 'page.tsx'), 'utf8');
    expect(pageSource).toContain('aria-label="Sync Health Banner"');
    expect(pageSource).toContain('Sync Status: Signed out');
    expect(pageSource).toContain('Sync Health: Unavailable');
    expect(pageSource).toContain('syncHealth.lastSyncStatus');
    expect(pageSource).toContain('Promise.allSettled');
    expect(pageSource).toContain('client.fetchSyncStatus(activeSession.token)');
  });

  it('registers device token via POST /api/v1/auth/device-token with and without optional deviceName', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          deviceToken: 'tok-ios-123456',
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          deviceToken: 'tok-default-87654321',
        }),
      });
    globalThis.fetch = fetchMock as any;

    const client = createWebAuthClient('http://localhost:4000/api/v1');
    const resNamed = await client.registerDeviceToken('jwt-token', {
      deviceToken: ' tok-ios-123456 ',
      deviceName: ' Work iPhone ',
    });
    expect(fetchMock.mock.calls[0][0]).toBe('http://localhost:4000/api/v1/auth/device-token');
    expect(fetchMock.mock.calls[0][1]).toMatchObject({
      method: 'POST',
      headers: expect.objectContaining({
        'Content-Type': 'application/json',
        Authorization: 'Bearer jwt-token',
      }),
    });
    expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toEqual({
      deviceToken: 'tok-ios-123456',
      deviceName: 'Work iPhone',
    });
    expect(resNamed).toEqual({ success: true, deviceToken: 'tok-ios-123456' });

    const resDefault = await client.registerDeviceToken('jwt-token', {
      deviceToken: 'tok-default-87654321',
    });
    expect(JSON.parse(String(fetchMock.mock.calls[1][1]?.body))).toEqual({
      deviceToken: 'tok-default-87654321',
    });
    expect(resDefault).toEqual({ success: true, deviceToken: 'tok-default-87654321' });
  });

  it('throws UNAUTHORIZED when registerDeviceToken receives 401', async () => {
    globalThis.fetch = vi.fn().mockResolvedValueOnce({
      ok: false,
      status: 401,
      json: async () => ({
        success: false,
        error: 'Unauthorized user session',
      }),
    }) as any;

    const client = createWebAuthClient('http://localhost:4000');
    await expect(
      client.registerDeviceToken('expired-jwt', { deviceToken: 'valid-token-1234' })
    ).rejects.toThrow('UNAUTHORIZED');
  });

  it('throws UNAUTHORIZED without network call when session token is empty for registerDeviceToken', async () => {
    const fetchMock = vi.fn();
    globalThis.fetch = fetchMock as any;

    const client = createWebAuthClient('http://localhost:4000');
    await expect(
      client.registerDeviceToken('   ', { deviceToken: 'valid-token-1234' })
    ).rejects.toThrow('UNAUTHORIZED');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('throws descriptive error when device-token returns non-success body', async () => {
    globalThis.fetch = vi.fn().mockResolvedValueOnce({
      ok: false,
      status: 400,
      json: async () => ({
        success: false,
        error: 'Invalid device token payload',
      }),
    }) as any;

    const client = createWebAuthClient('http://localhost:4000');
    await expect(
      client.registerDeviceToken('jwt-token', { deviceToken: 'valid-token-1234' })
    ).rejects.toThrow('Invalid device token payload');
  });

  it('never persists or logs registered device tokens in auth.ts or page.tsx', () => {
    const authSource = readFileSync(path.resolve(__dirname, '../auth.ts'), 'utf8');
    const pageSource = readFileSync(path.resolve(__dirname, '../../app/page.tsx'), 'utf8');

    expect(authSource).not.toContain('console.log');
    expect(pageSource).not.toContain('console.log');
    expect(pageSource).toContain('aria-label="Device Token Settings"');
    expect(pageSource).toContain('setIssuedDeviceToken(res.deviceToken)');
    expect(pageSource).toContain('Settings & Device Tokens: Sign in required');
    // Only session persistence exists via WEB_SESSION_STORAGE_KEY; registerDeviceToken never calls saveWebSession or localStorage
    const regIdx = authSource.indexOf('async registerDeviceToken');
    const regSlice = authSource.slice(regIdx);
    expect(regSlice).not.toContain('localStorage');
    expect(regSlice).not.toContain('saveWebSession');
  });

  it('formats non-INR session user currency without INR fallback', () => {
    const formatted = formatCurrencyAmount(1234.5, 'USD');
    expect(formatted).not.toContain('₹');
    expect(formatted).not.toContain('INR');
    expect(formatted).toContain('1,234.50');
    expect(formatted).toMatch(/\$|USD/);
  });

  it('falls back to DEFAULT_CURRENCY INR when session user currency is missing', () => {
    const formatted = formatCurrencyAmount(987.6, undefined);
    expect(formatted).toContain('987.60');
    expect(formatted).toMatch(/₹|INR/);
  });

  it('honors explicit per-transaction currency over session user currency', () => {
    const formatted = formatCurrencyAmount(250, 'USD', 'EUR');
    expect(formatted).toContain('250.00');
    expect(formatted).toMatch(/€|EUR/);
    expect(formatted).not.toContain('$');
  });

  it('falls back safely without throwing on invalid currency codes and routes page.tsx amounts via formatter', () => {
    const formatted = formatCurrencyAmount(50, 'INVALID_999');
    expect(formatted).toContain('INVALID_999');
    expect(formatted).toContain('50.00');

    const pageSource = readFileSync(path.resolve(__dirname, '../../app/page.tsx'), 'utf8');
    expect(pageSource).not.toContain('₹');
    expect(pageSource).not.toContain("'INR'");
    expect(pageSource).toContain("formatCurrencyAmount(data?.totalSpend || 0, session.user.currency)");
    expect(pageSource).toContain("formatCurrencyAmount(tx.amount, session.user.currency, tx.currency)");
  });

  it('builds DELETE TRANSACTION SyncQueueItem payload and archives via sdk.pushSync', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({
        success: true,
        syncedIds: ['q-del-1'],
        conflicts: [],
      }),
    });
    globalThis.fetch = fetchMock as any;

    const client = createWebAuthClient('http://localhost:4000/api/v1');
    const res = await client.archiveTransaction(
      'jwt-token',
      { id: 'tx-archive-1', fingerprint: 'fp-archive-1' },
      'q-del-1'
    );

    expect(fetchMock.mock.calls[0][0]).toBe('http://localhost:4000/api/v1/sync/push');
    expect(fetchMock.mock.calls[0][1]?.headers).toMatchObject({
      Authorization: 'Bearer jwt-token',
    });
    const sent = JSON.parse(String(fetchMock.mock.calls[0][1]?.body));
    expect(sent.changes).toHaveLength(1);
    expect(Object.keys(sent.changes[0]).sort()).toEqual([
      'clientTimestamp',
      'entityId',
      'entityType',
      'operation',
      'payload',
      'queueId',
    ]);
    expect(sent.changes[0]).toEqual({
      queueId: 'q-del-1',
      entityId: 'tx-archive-1',
      entityType: 'TRANSACTION',
      operation: 'DELETE',
      payload: { fingerprint: 'fp-archive-1' },
      clientTimestamp: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/),
    });
    expect(res).toEqual({
      synced: true,
      queueId: 'q-del-1',
      syncedIds: ['q-del-1'],
      conflicts: [],
      error: undefined,
    });
  });

  it('marks archive unsynced with conflict message when sdk.pushSync returns conflict or omits queueId', async () => {
    globalThis.fetch = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          syncedIds: [],
          conflicts: [{ queueId: 'q-del-conflict', error: 'Transaction not found' }],
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          syncedIds: [],
          conflicts: [],
        }),
      }) as any;

    const client = createWebAuthClient('http://localhost:4000');
    const conflictRes = await client.archiveTransaction(
      'jwt-token',
      { id: 'tx-missing', fingerprint: 'fp-missing' },
      'q-del-conflict'
    );
    expect(conflictRes.synced).toBe(false);
    expect(conflictRes.error).toBe('Transaction not found');

    const unconfirmedRes = await client.archiveTransaction(
      'jwt-token',
      { id: 'tx-unconfirmed', fingerprint: 'fp-u' },
      'q-del-missing-id'
    );
    expect(unconfirmedRes.synced).toBe(false);
    expect(unconfirmedRes.error).toContain('did not confirm');
  });

  it('propagates network errors during archiveTransaction cleanly', async () => {
    globalThis.fetch = vi.fn().mockRejectedValueOnce(new TypeError('Archive network error')) as any;

    const client = createWebAuthClient('http://localhost:4000');
    await expect(
      client.archiveTransaction('jwt-token', { id: 'tx-1', fingerprint: 'fp-1' }, 'q-del-net')
    ).rejects.toThrow('Archive network error');
  });

  it('rejects unauthenticated archiveTransaction before sending any request and maps 401 to UNAUTHORIZED', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce({
      ok: false,
      status: 401,
      json: async () => ({ success: false, error: 'Unauthorized: Invalid or expired access token' }),
    });
    globalThis.fetch = fetchMock as any;

    const client = createWebAuthClient('http://localhost:4000');
    await expect(
      client.archiveTransaction('   ', { id: 'tx-1', fingerprint: 'fp-1' }, 'q-del-empty')
    ).rejects.toThrow('UNAUTHORIZED');
    expect(fetchMock).not.toHaveBeenCalled();

    await expect(
      client.archiveTransaction('expired-jwt', { id: 'tx-1', fingerprint: 'fp-1' }, 'q-del-401')
    ).rejects.toThrow('UNAUTHORIZED');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('renders Archive button in page.tsx that disables while busy, confirms syncedIds, removes row / marks ARCHIVED, and keeps row on error', () => {
    const pageSource = readFileSync(path.resolve(__dirname, '../../app/page.tsx'), 'utf8');
    expect(pageSource).toContain('handleArchiveTransaction');
    expect(pageSource).toContain('client.archiveTransaction(session.token, tx)');
    expect(pageSource).toMatch(/disabled=\{isRowBusy\}[\s\S]{0,120}handleArchiveTransaction\(tx\)/);
    expect(pageSource).toContain('setBusyTxIds((prev) => ({ ...prev, [tx.id]: true }))');
    expect(pageSource).toContain("const archivedStatus: TransactionStatus = 'ARCHIVED';");
    expect(pageSource).toMatch(
      /if \(result\.synced && result\.syncedIds\.includes\(result\.queueId\)\)[\s\S]*setArchiveNotice\(`Marked "\$\{tx\.merchant\}" as \$\{archivedStatus\}\.`\)[\s\S]*setPendingTransactions\(\(prev\) => prev\.filter\(\(item\) => item\.id !== tx\.id\)\)[\s\S]*await loadSummary\(session\)[\s\S]*else \{[\s\S]*setRowErrors/
    );
  });
});
