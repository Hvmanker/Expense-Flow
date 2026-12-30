import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import * as envModule from '../env.js';

describe('G7 Environment Validation & Example Sync', () => {
  it('rejects non-64-hex ENCRYPTION_KEY and invalid optional SMTP/app/log env values', () => {
    const parseEnv = (envModule as any).parseEnv;
    expect(typeof parseEnv).toBe('function');

    expect(() =>
      parseEnv({
        ENCRYPTION_KEY: 'too-short-or-non-hex',
      })
    ).toThrow(/ENCRYPTION_KEY/);

    expect(() =>
      parseEnv({
        NEXT_PUBLIC_APP_URL: 'not-a-url',
      })
    ).toThrow();

    expect(() =>
      parseEnv({
        SMTP_PORT: '99999',
      })
    ).toThrow();

    expect(() =>
      parseEnv({
        LOG_LEVEL: 'verbose',
      })
    ).toThrow();

    const ok = parseEnv({
      ENCRYPTION_KEY: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
      LOG_LEVEL: 'debug',
      NEXT_PUBLIC_APP_URL: 'https://app.expenseflow.ai',
      SMTP_HOST: 'smtp.example.com',
      SMTP_PORT: '587',
      SMTP_SECURE: 'false',
    });
    expect(ok.LOG_LEVEL).toBe('debug');
    expect(ok.SMTP_PORT).toBe(587);
    expect(ok.SMTP_SECURE).toBe(false);
  });

  it('keeps root and api .env.example files synchronized with validated env keys', () => {
    const repoRoot = path.resolve(__dirname, '../../../../..');
    const rootExample = readFileSync(path.join(repoRoot, '.env.example'), 'utf8');
    const apiExample = readFileSync(path.join(repoRoot, 'apps/api/.env.example'), 'utf8');

    for (const key of ['CORS_ORIGIN', 'LOG_LEVEL', 'NEXT_PUBLIC_APP_URL', 'QUEUE_ALERT_WEBHOOK_URL', 'SMTP_HOST']) {
      expect(rootExample).toContain(key);
      expect(apiExample).toContain(key);
    }
  });
});
