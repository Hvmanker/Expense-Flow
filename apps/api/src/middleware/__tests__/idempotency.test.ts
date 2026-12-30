import { describe, it, expect, vi, beforeEach } from 'vitest';
import { EventEmitter } from 'events';
import http from 'http';
import jwt from 'jsonwebtoken';
import { idempotencyMiddleware } from '../idempotency.middleware.js';
import { Request, Response } from 'express';
import * as redisClient from '../../redis/client.js';
import { app } from '../../server.js';
import { env } from '../../config/env.js';
import { TransactionModel } from '@expenseflow/database';

describe('Idempotency Middleware', () => {
  let mockReq: Partial<Request>;
  let mockRes: Partial<Response>;
  let nextFunction: ReturnType<typeof vi.fn>;
  let headers: Record<string, string>;

  beforeEach(() => {
    headers = {};
    mockReq = {
      method: 'POST',
      headers: {},
      originalUrl: '/api/v1/transactions',
      body: { amount: 500, currency: 'INR' },
      user: { id: 'user-1', email: 'user@example.com', role: 'USER' },
    };
    mockRes = {
      statusCode: 200,
      setHeader: vi.fn((key: string, value: string) => {
        headers[key] = value;
        return mockRes as Response;
      }),
      status: vi.fn(function (this: any, code: number) {
        this.statusCode = code;
        return this;
      }),
      json: vi.fn(function (this: any, body: any) {
        return body;
      }),
    };
    nextFunction = vi.fn();
  });

  it('should ignore GET requests without caching', async () => {
    mockReq.method = 'GET';
    mockReq.headers = { 'idempotency-key': 'test-key-1' };

    await idempotencyMiddleware(mockReq as Request, mockRes as Response, nextFunction);
    expect(nextFunction).toHaveBeenCalled();
  });

  it('should set X-Cache MISS on first POST request and cache response', async () => {
    mockReq.method = 'POST';
    mockReq.headers = { 'idempotency-key': 'test-unique-key-1' };

    await idempotencyMiddleware(mockReq as Request, mockRes as Response, nextFunction);
    expect(nextFunction).toHaveBeenCalled();

    // Simulate route handler calling res.json
    mockRes.json!({ success: true, orderId: 123 });
    expect(mockRes.setHeader).toHaveBeenCalledWith('X-Cache', 'MISS');
  });

  it('should return cached response on subsequent request with same idempotency key', async () => {
    const key = 'test-repeat-key-999';

    // First Request
    mockReq.headers = { 'idempotency-key': key };
    await idempotencyMiddleware(mockReq as Request, mockRes as Response, nextFunction);
    mockRes.status!(201).json!({ orderId: 999, status: 'created' });

    // Second Request with same key
    const nextFunction2 = vi.fn();
    const mockRes2: Partial<Response> = {
      statusCode: 200,
      setHeader: vi.fn(),
      status: vi.fn(function (this: any, code: number) {
        this.statusCode = code;
        return this;
      }),
      json: vi.fn(function (this: any, body: any) {
        return body;
      }),
    };

    await idempotencyMiddleware(mockReq as Request, mockRes2 as Response, nextFunction2);

    expect(mockRes2.status).toHaveBeenCalledWith(201);
    expect(mockRes2.json).toHaveBeenCalledWith({ orderId: 999, status: 'created' });
    expect(mockRes2.setHeader).toHaveBeenCalledWith('X-Cache', expect.stringContaining('HIT'));
    expect(nextFunction2).not.toHaveBeenCalled();
  });

  it('should reject reuse of an idempotency key with a different payload', async () => {
    const key = 'payload-mismatch-key';
    mockReq.headers = { 'idempotency-key': key };

    await idempotencyMiddleware(mockReq as Request, mockRes as Response, nextFunction);
    mockRes.status!(201).json!({ transactionId: 'tx-1' });

    const mismatchedRequest = {
      ...mockReq,
      body: { amount: 999, currency: 'INR' },
    } as Request;
    const nextFunction2 = vi.fn();
    const mockRes2: Partial<Response> = {
      statusCode: 200,
      setHeader: vi.fn(),
      status: vi.fn(function (this: any, code: number) {
        this.statusCode = code;
        return this;
      }),
      json: vi.fn(function (this: any, body: any) {
        return body;
      }),
    };

    await idempotencyMiddleware(mismatchedRequest, mockRes2 as Response, nextFunction2);

    expect(mockRes2.status).toHaveBeenCalledWith(409);
    expect(mockRes2.json).toHaveBeenCalledWith(
      expect.objectContaining({ error: expect.stringContaining('different payload') })
    );
    expect(nextFunction2).not.toHaveBeenCalled();
  });

  it('should reject a concurrent request while the first request is in flight', async () => {
    const key = 'concurrent-request-key';
    mockReq.headers = { 'idempotency-key': key };

    await idempotencyMiddleware(mockReq as Request, mockRes as Response, nextFunction);
    expect(nextFunction).toHaveBeenCalledTimes(1);

    const nextFunction2 = vi.fn();
    const mockRes2: Partial<Response> = {
      statusCode: 200,
      setHeader: vi.fn(),
      status: vi.fn(function (this: any, code: number) {
        this.statusCode = code;
        return this;
      }),
      json: vi.fn(function (this: any, body: any) {
        return body;
      }),
    };

    await idempotencyMiddleware(mockReq as Request, mockRes2 as Response, nextFunction2);

    expect(mockRes2.status).toHaveBeenCalledWith(409);
    expect(mockRes2.json).toHaveBeenCalledWith(
      expect.objectContaining({ error: expect.stringContaining('in progress') })
    );
    expect(nextFunction2).not.toHaveBeenCalled();
  });

  it('should release a Redis lock only through an owner-token compare-and-delete script', async () => {
    const get = vi.fn().mockResolvedValue(null);
    const set = vi.fn().mockResolvedValue('OK');
    const evalScript = vi.fn().mockResolvedValue(1);
    vi.spyOn(redisClient, 'isRedisConnected').mockReturnValue(true);
    vi.spyOn(redisClient, 'getRedisClient').mockReturnValue({ get, set, eval: evalScript } as any);
    mockReq.headers = { 'idempotency-key': 'redis-owner-token' };

    await idempotencyMiddleware(mockReq as Request, mockRes as Response, nextFunction);
    mockRes.json!({ success: true });

    expect(set).toHaveBeenCalledWith(
      expect.stringContaining('redis-owner-token:lock'),
      expect.any(String),
      'EX',
      30,
      'NX'
    );
    const ownerToken = set.mock.calls[0][1];
    await vi.waitFor(() => expect(evalScript).toHaveBeenCalled());
    expect(evalScript.mock.calls[0][1]).toBe(1);
    expect(evalScript.mock.calls[0][2]).toContain('redis-owner-token:lock');
    expect(evalScript.mock.calls[0][3]).toBe(ownerToken);
  });

  it('should isolate idempotency cache across authenticated users on live Express routes', async () => {
    vi.spyOn(redisClient, 'isRedisConnected').mockReturnValue(false);
    const userAId = '507f1f77bcf86cd799439011';
    const userBId = '507f1f77bcf86cd799439022';
    const now = new Date();

    vi.spyOn(TransactionModel, 'find').mockImplementation(((filter: any) => ({
      lean: async () => {
        const uid = filter?.userId?.toString();
        return [
          {
            _id: uid === userAId ? '507f1f77bcf86cd7994390aa' : '507f1f77bcf86cd7994390bb',
            userId: uid,
            fingerprint: `fp-${uid}`,
            amount: uid === userAId ? 100 : 200,
            currency: 'INR',
            merchant: uid === userAId ? 'UserA Secret Merchant' : 'UserB Own Merchant',
            bank: 'HDFC',
            paymentMethod: 'UPI',
            status: 'CONFIRMED',
            occurredAt: now,
            createdAt: now,
            updatedAt: now,
          },
        ];
      },
    })) as any);

    const tokenA = jwt.sign({ id: userAId, email: 'a@example.com', role: 'USER' }, env.JWT_SECRET);
    const tokenB = jwt.sign({ id: userBId, email: 'b@example.com', role: 'USER' }, env.JWT_SECRET);

    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const address = server.address() as { port: number };
    const baseUrl = `http://127.0.0.1:${address.port}`;

    try {
      const resA = await fetch(`${baseUrl}/api/v1/sync/pull`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${tokenA}`,
          'Idempotency-Key': 'shared-sync-key-1',
        },
        body: JSON.stringify({ lastSyncTimestamp: '' }),
      });
      const bodyA: any = await resA.json();
      expect(resA.status).toBe(200);
      expect(resA.headers.get('x-cache')).toBe('MISS');
      expect(bodyA.transactions[0].merchant).toBe('UserA Secret Merchant');

      const resB = await fetch(`${baseUrl}/api/v1/sync/pull`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${tokenB}`,
          'Idempotency-Key': 'shared-sync-key-1',
        },
        body: JSON.stringify({ lastSyncTimestamp: '' }),
      });
      const bodyB: any = await resB.json();
      expect(resB.status).toBe(200);
      expect(resB.headers.get('x-cache')).toBe('MISS');
      expect(bodyB.transactions[0].merchant).toBe('UserB Own Merchant');
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('should release in-flight lock if response closes without res.json', async () => {
    const emitter = new EventEmitter();
    const nonJsonRes: any = Object.assign(emitter, {
      statusCode: 500,
      setHeader: vi.fn(),
      status: vi.fn(function (this: any, code: number) {
        this.statusCode = code;
        return this;
      }),
      json: vi.fn((body: any) => body),
    });

    mockReq.headers = { 'idempotency-key': 'non-json-close-key' };
    await idempotencyMiddleware(mockReq as Request, nonJsonRes as Response, nextFunction);
    expect(nextFunction).toHaveBeenCalledTimes(1);

    emitter.emit('close');

    const nextFunction2 = vi.fn();
    await idempotencyMiddleware(mockReq as Request, mockRes as Response, nextFunction2);
    expect(nextFunction2).toHaveBeenCalledTimes(1);
  });
});
