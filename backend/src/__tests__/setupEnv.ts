import path from 'node:path';

const rootDir = path.resolve(__dirname, '../../');

process.env.COOKIE_SECRET ??= 'test-cookie-secret';
process.env.SESSION_TTL ??= '900';
process.env.AAT_SLOT_SECONDS ??= '30';
process.env.AAT_WINDOW_SLOTS ??= '2';
process.env.CHALLENGE_TTL ??= '60';
process.env.TAG_LEN ??= '12';
process.env.RATE_LIMIT_IP ??= '60';
process.env.RATE_LIMIT_CHALLENGE ??= '10';
process.env.SCOPE_ID ??= '1';
process.env.SCOPE_TYPE ??= '1';
process.env.USERS_FILE ??= path.join(rootDir, 'data', 'users.sample.json');
process.env.USERS_ENCRYPTION_KEY ??= '3Zgn3kwMCd7vV7FcLoYfQhY29KHdcxpyVSNpbpeCCbU=';
