import { describe, it, expect, vi, beforeEach } from 'vitest';
import http from 'http';
import jwt from 'jsonwebtoken';
import { app } from '../../../server.js';
import { env } from '../../../config/env.js';
import { DeviceTokenModel } from '@expenseflow/database';

describe('G6 Auth & Sync Route Validation / RBAC', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  async function withServer(fn: (baseUrl: string) => Promise<void>) {
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const address = server.address() as { port: number };
    try {
      await fn(`http://127.0.0.1:${address.port}`);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }

  it('rejects malformed email on POST /api/v1/auth/login with 400', async () => {
    await withServer(async (baseUrl) => {
      const res = await fetch(`${baseUrl}/api/v1/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'not-an-email' }),
      });
      const body: any = await res.json();
      expect(res.status).toBe(400);
      expect(body.success).toBe(false);
    });
  });

  it('rejects missing or too-short deviceToken on POST /api/v1/auth/device-token with 400', async () => {
    const token = jwt.sign({ id: '507f1f77bcf86cd799439011', email: 'u@example.com', role: 'USER' }, env.JWT_SECRET);
    await withServer(async (baseUrl) => {
      const res = await fetch(`${baseUrl}/api/v1/auth/device-token`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ deviceToken: 'short' }),
      });
      expect(res.status).toBe(400);
    });
  });

  it('enforces requireRole RBAC on POST /api/v1/auth/device-token with 403 for disallowed role', async () => {
    const createSpy = vi.spyOn(DeviceTokenModel, 'findOneAndUpdate').mockResolvedValue({ deviceToken: 'tok-12345678' } as any);
    const badRoleToken = jwt.sign(
      { id: '507f1f77bcf86cd799439011', email: 'u@example.com', role: 'GUEST' },
      env.JWT_SECRET
    );
    await withServer(async (baseUrl) => {
      const res = await fetch(`${baseUrl}/api/v1/auth/device-token`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${badRoleToken}`,
        },
        body: JSON.stringify({ deviceToken: 'valid-device-token-1234', deviceName: 'iPhone' }),
      });
      expect(res.status).toBe(403);
      expect(createSpy).not.toHaveBeenCalled();
    });
  });

  it('rejects malformed SyncQueueItem payload on POST /api/v1/sync/push with 400', async () => {
    const token = jwt.sign({ id: '507f1f77bcf86cd799439011', email: 'u@example.com', role: 'USER' }, env.JWT_SECRET);
    await withServer(async (baseUrl) => {
      const res = await fetch(`${baseUrl}/api/v1/sync/push`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          changes: [{ queueId: 'q1', operation: 'INVALID_OP', entityType: 'TRANSACTION' }],
        }),
      });
      expect(res.status).toBe(400);
    });
  });

  it('rejects invalid lastSyncTimestamp on POST /api/v1/sync/pull with 400 instead of 500', async () => {
    const token = jwt.sign({ id: '507f1f77bcf86cd799439011', email: 'u@example.com', role: 'USER' }, env.JWT_SECRET);
    await withServer(async (baseUrl) => {
      const res = await fetch(`${baseUrl}/api/v1/sync/pull`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ lastSyncTimestamp: 'not-a-valid-date' }),
      });
      expect(res.status).toBe(400);
    });
  });
});
