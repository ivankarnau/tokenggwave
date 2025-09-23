import fs from 'node:fs';
import path from 'node:path';
import dotenv from 'dotenv';

dotenv.config();

const toArray = (value: string | undefined): string[] =>
  (value ?? '')
    .split(',')
    .map((item) => item.trim())
    .filter((item) => item.length > 0);

const requireEnv = (key: string): string => {
  const value = process.env[key];
  if (typeof value === 'string' && value.length > 0) {
    return value;
  }
  throw new Error(`Environment variable ${key} is required`);
};

const requireInt = (key: string): number => {
  const raw = requireEnv(key);
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) {
    throw new Error(`Environment variable ${key} must be a finite number`);
  }
  return parsed;
};

const resolveUsersFile = (): string => {
  const target = path.resolve(requireEnv('USERS_FILE'));
  if (!fs.existsSync(target)) {
    throw new Error(`USERS_FILE points to missing file: ${target}`);
  }
  return target;
};

const resolveUsersEncryptionKey = (): Buffer => {
  const raw = requireEnv('USERS_ENCRYPTION_KEY');
  let key: Buffer;
  try {
    key = Buffer.from(raw, 'base64');
  } catch (err) {
    throw new Error('USERS_ENCRYPTION_KEY must be a base64-encoded 32-byte key');
  }
  if (key.length !== 32) {
    throw new Error('USERS_ENCRYPTION_KEY must decode to exactly 32 bytes');
  }
  return key;
};

const toOptionalInt = (key: string, fallback: number): number => {
  const raw = process.env[key];
  if (typeof raw === 'undefined') {
    return fallback;
  }
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) {
    throw new Error(`Environment variable ${key} must be a finite number`);
  }
  return parsed;
};

export const config = {
  port: toOptionalInt('PORT', 4000),
  host: process.env.HOST ?? '0.0.0.0',
  logLevel: process.env.LOG_LEVEL ?? 'info',
  cookieSecret: requireEnv('COOKIE_SECRET'),
  sessionTtlSeconds: requireInt('SESSION_TTL'),
  slotSeconds: requireInt('AAT_SLOT_SECONDS'),
  windowSlots: requireInt('AAT_WINDOW_SLOTS'),
  challengeTtlSeconds: requireInt('CHALLENGE_TTL'),
  tagLength: requireInt('TAG_LEN'),
  allowedOrigins: toArray(process.env.ALLOWED_ORIGINS),
  rateLimitPerIp: requireInt('RATE_LIMIT_IP'),
  rateLimitPerChallenge: requireInt('RATE_LIMIT_CHALLENGE'),
  scopeId: requireInt('SCOPE_ID'),
  scopeType: requireInt('SCOPE_TYPE'),
  storage: {
    usersFile: resolveUsersFile(),
  },
  secrets: {
    usersEncryptionKey: resolveUsersEncryptionKey(),
  },
};

export type AppConfig = typeof config;
