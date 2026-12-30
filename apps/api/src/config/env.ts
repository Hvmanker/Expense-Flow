import { z } from 'zod';
import dotenv from 'dotenv';

dotenv.config();

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  PORT: z.coerce.number().default(4000),
  LOG_LEVEL: z
    .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
    .default('info'),
  MONGODB_URI: z
    .string()
    .default('mongodb://localhost:27017/expenseflow'),
  REDIS_URL: z
    .string()
    .default('redis://localhost:6379'),
  JWT_SECRET: z
    .string()
    .min(16, 'JWT_SECRET must be at least 16 characters')
    .default('supersecret_jwt_access_key_change_in_production_32bytes'),
  JWT_REFRESH_SECRET: z
    .string()
    .min(16, 'JWT_REFRESH_SECRET must be at least 16 characters')
    .default('supersecret_jwt_refresh_key_change_in_production'),
  ENCRYPTION_KEY: z
    .string()
    .regex(/^[0-9a-fA-F]{64}$/, 'ENCRYPTION_KEY must be a 64-character hex string')
    .default('0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef'),
  OLLAMA_HOST: z
    .string()
    .default('http://localhost:11434'),
  NEXT_PUBLIC_APP_URL: z.string().url().default('http://localhost:3000'),
  SMTP_HOST: z.string().min(1).optional(),
  SMTP_PORT: z.coerce.number().int().min(1).max(65535).default(587),
  SMTP_SECURE: z
    .enum(['true', 'false'])
    .optional()
    .transform((v) => v === 'true'),
  SMTP_USER: z.string().min(1).optional(),
  SMTP_PASS: z.string().min(1).optional(),
  SMTP_FROM: z.string().min(1).optional(),
  QUEUE_CONCURRENCY: z.coerce.number().int().positive().default(5),
  QUEUE_RATE_LIMIT_MAX: z.coerce.number().int().positive().default(20),
  QUEUE_RATE_LIMIT_DURATION_MS: z.coerce.number().int().positive().default(1000),
  QUEUE_ALERT_WEBHOOK_URL: z.string().url().optional(),
  CORS_ORIGIN: z
    .string()
    .default('*'),
});

export type EnvConfig = z.infer<typeof envSchema>;

export function parseEnv(rawEnv: Record<string, string | undefined>): EnvConfig {
  const result = envSchema.safeParse(rawEnv);
  if (!result.success) {
    const formatted = JSON.stringify(result.error.format());
    throw new Error(`Invalid application configuration: ${formatted}`);
  }
  return result.data;
}

let parsedEnv: EnvConfig;
try {
  parsedEnv = parseEnv(process.env);
} catch (err: any) {
  console.error('❌ Invalid application configuration:', err.message);
  process.exit(1);
}

export const env = parsedEnv;

// Runtime production security guard
if (env.NODE_ENV === 'production') {
  const unsafeProductionSettings = [
    env.JWT_SECRET.includes('supersecret_jwt') ? 'JWT_SECRET' : null,
    env.JWT_REFRESH_SECRET.includes('supersecret_jwt') ? 'JWT_REFRESH_SECRET' : null,
    env.ENCRYPTION_KEY === '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef'
      ? 'ENCRYPTION_KEY'
      : null,
    env.CORS_ORIGIN === '*' ? 'CORS_ORIGIN' : null,
    !env.QUEUE_ALERT_WEBHOOK_URL ? 'QUEUE_ALERT_WEBHOOK_URL' : null,
  ].filter(Boolean);

  if (unsafeProductionSettings.length > 0) {
    console.error(
      `FATAL: Unsafe production configuration: ${unsafeProductionSettings.join(', ')}`
    );
    process.exit(1);
  }
}
