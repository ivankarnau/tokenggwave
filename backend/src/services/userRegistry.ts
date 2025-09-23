import fs from 'node:fs/promises';
import { dirname } from 'node:path';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { z } from 'zod';
import { UserRecord } from '../types/aat';

const legacyUserSchema = z.object({
  userId: z.string(),
  displayName: z.string().optional(),
  kid: z.number().int().nonnegative(),
  scopeType: z.number().int().nonnegative(),
  scopeId: z.number().int().nonnegative(),
  seedB64: z.string(),
});

const persistedUserSchema = legacyUserSchema.extend({
  seedEnc: z.string(),
}).omit({ seedB64: true });

type LegacyUser = z.infer<typeof legacyUserSchema>;
type PersistedUser = z.infer<typeof persistedUserSchema>;

export class UserRegistry {
  private readonly usersByKid = new Map<number, UserRecord>();
  private readonly usersByUserId = new Map<string, UserRecord>();
  private loaded = false;

  private static readonly ivLength = 12;
  private static readonly authTagLength = 16;

  constructor(private readonly filePath: string, private readonly encryptionKey: Buffer) {
    if (encryptionKey.length !== 32) {
      throw new Error('invalid_user_seed_key');
    }
  }

  async load(): Promise<void> {
    if (this.loaded) {
      return;
    }

    let parsed: Array<PersistedUser | LegacyUser> = [];
    let sawLegacyFormat = false;
    try {
      const contents = await fs.readFile(this.filePath, 'utf-8');
      const raw = JSON.parse(contents);
      const parse = z
        .array(z.union([persistedUserSchema, legacyUserSchema]))
        .safeParse(raw);
      if (!parse.success) {
        throw parse.error;
      }
      parsed = parse.data;
      sawLegacyFormat = parsed.some((entry) => 'seedB64' in entry);
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') {
        throw err;
      }
      await this.persist();
    }

    const normalized = parsed.map((entry) => this.toUserRecord(entry));
    this.replaceAll(normalized);

    this.loaded = true;

    if (sawLegacyFormat && normalized.length > 0) {
      await this.persist();
    }
  }

  getByKid(kid: number): UserRecord | undefined {
    return this.usersByKid.get(kid);
  }

  getByUserId(userId: string): UserRecord | undefined {
    return this.usersByUserId.get(userId);
  }

  list(): UserRecord[] {
    return Array.from(this.usersByKid.values()).map((entry) => ({ ...entry }));
  }

  async createUser(input: {
    userId: string;
    displayName?: string;
    scopeId: number;
    scopeType: number;
  }): Promise<UserRecord> {
    await this.load();

    if (this.usersByUserId.has(input.userId)) {
      throw new Error('userId_exists');
    }

    const kid = this.generateUniqueKid();
    const seedB64 = randomBytes(32).toString('base64');
    const record: UserRecord = {
      userId: input.userId,
      displayName: input.displayName,
      kid,
      scopeId: input.scopeId,
      scopeType: input.scopeType,
      seedB64,
    };

    this.usersByKid.set(kid, record);
    this.usersByUserId.set(record.userId, record);
    await this.persist();

    return { ...record };
  }

  private replaceAll(entries: UserRecord[]): void {
    this.usersByKid.clear();
    this.usersByUserId.clear();
    for (const entry of entries) {
      const record: UserRecord = {
        userId: entry.userId,
        displayName: entry.displayName,
        kid: entry.kid,
        scopeType: entry.scopeType,
        scopeId: entry.scopeId,
        seedB64: entry.seedB64,
      };
      this.usersByKid.set(record.kid, record);
      this.usersByUserId.set(record.userId, record);
    }
  }

  private async persist(): Promise<void> {
    const entries = Array.from(this.usersByKid.values())
      .sort((a, b) => a.userId.localeCompare(b.userId))
      .map((record) => {
        const base = {
          userId: record.userId,
          kid: record.kid,
          scopeType: record.scopeType,
          scopeId: record.scopeId,
          seedEnc: this.encryptSeed(record.seedB64),
        };
        if (record.displayName) {
          return { ...base, displayName: record.displayName };
        }
        return base;
      });

    await fs.mkdir(dirname(this.filePath), { recursive: true });
    await fs.writeFile(this.filePath, `${JSON.stringify(entries, null, 2)}\n`);
  }

  private toUserRecord(entry: PersistedUser | LegacyUser): UserRecord {
    const base = {
      userId: entry.userId,
      displayName: entry.displayName,
      kid: entry.kid,
      scopeType: entry.scopeType,
      scopeId: entry.scopeId,
    };

    if ('seedEnc' in entry) {
      return {
        ...base,
        seedB64: this.decryptSeed(entry.seedEnc),
      };
    }

    return {
      ...base,
      seedB64: entry.seedB64,
    };
  }

  private encryptSeed(seedB64: string): string {
    const iv = randomBytes(UserRegistry.ivLength);
    const cipher = createCipheriv('aes-256-gcm', this.encryptionKey, iv);
    const ciphertext = Buffer.concat([
      cipher.update(Buffer.from(seedB64, 'base64')),
      cipher.final(),
    ]);
    const tag = cipher.getAuthTag();
    return Buffer.concat([iv, tag, ciphertext]).toString('base64');
  }

  private decryptSeed(payload: string): string {
    const data = Buffer.from(payload, 'base64');
    if (data.length <= UserRegistry.ivLength + UserRegistry.authTagLength) {
      throw new Error('invalid_seed_payload');
    }
    const iv = data.subarray(0, UserRegistry.ivLength);
    const tag = data.subarray(
      UserRegistry.ivLength,
      UserRegistry.ivLength + UserRegistry.authTagLength,
    );
    const ciphertext = data.subarray(UserRegistry.ivLength + UserRegistry.authTagLength);
    const decipher = createDecipheriv('aes-256-gcm', this.encryptionKey, iv);
    decipher.setAuthTag(tag);
    const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    return plaintext.toString('base64');
  }

  private generateUniqueKid(): number {
    let attempt = 0;
    while (attempt < 10_000) {
      const candidate = randomBytes(4).readUInt32LE(0);
      if (!this.usersByKid.has(candidate)) {
        return candidate;
      }
      attempt += 1;
    }
    throw new Error('unable_to_allocate_kid');
  }
}
