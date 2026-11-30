import {
  AccountClaimRequestSchema,
  AgentGrantSecretSchema,
  LegacyPasswordCredentialSchema,
  PasswordTokenSchema,
  PrivateProfileSchema,
} from '@cfp/shared/schemas';
import type {
  AccountClaimRequest,
  AgentGrantSecret,
  LegacyPasswordCredential,
  PasswordToken,
  PrivateProfile,
} from '@cfp/shared/schemas';
import type { PrivateIndices, PrivateStore, PrivateStoreTx } from './interface.js';

/** The `bySlackUserId` key: one site account per Slack user within a workspace. */
export function slackKey(teamId: string, userId: string): string {
  return `${teamId}:${userId}`;
}

/**
 * Shared in-memory state and logic for both PrivateStore backends.
 *
 * Subclasses implement readRaw() and writeRaw() to fetch/persist the
 * serialized .jsonl content. The rest of the interface is handled here.
 */
export abstract class BasePrivateStore implements PrivateStore {
  protected profiles: Map<string, PrivateProfile> = new Map();
  protected legacyPasswords: Map<string, LegacyPasswordCredential> = new Map();
  protected passwordTokens: Map<string, PasswordToken> = new Map();
  protected claimRequests: Map<string, AccountClaimRequest> = new Map();
  /** Agent grant token hashes, keyed by grantId. */
  protected grantSecrets: Map<string, AgentGrantSecret> = new Map();
  /** tokenHash → grantId, rebuilt with the indices. */
  protected grantIdByHash: Map<string, string> = new Map();

  readonly indices: PrivateIndices = {
    byEmail: new Map(),
    byUnsubscribeToken: new Map(),
    legacyPasswordByPersonId: this.legacyPasswords,
    bySlackUserId: new Map(),
  };

  /** Fetch the raw bytes of a .jsonl file by key. Return null if absent. */
  protected abstract readRaw(key: string): Promise<string | null>;
  /** Atomically write raw bytes to a .jsonl file by key. */
  protected abstract writeRaw(key: string, content: string): Promise<void>;

  async load(): Promise<void> {
    await Promise.all([
      this.loadProfiles(),
      this.loadLegacyPasswords(),
      this.loadPasswordTokens(),
      this.loadClaimRequests(),
      this.loadGrantSecrets(),
    ]);
    this.rebuildIndices();
  }

  private async loadProfiles(): Promise<void> {
    const raw = await this.readRaw('profiles.jsonl');
    this.profiles = parseJsonl(raw, PrivateProfileSchema);
  }

  private async loadLegacyPasswords(): Promise<void> {
    const raw = await this.readRaw('legacy-passwords.jsonl');
    const loaded = parseJsonl(raw, LegacyPasswordCredentialSchema);
    this.legacyPasswords = loaded;
    // Update the indices reference since legacyPasswords Map is replaced
    (this.indices as { legacyPasswordByPersonId: Map<string, LegacyPasswordCredential> }).legacyPasswordByPersonId =
      this.legacyPasswords;
  }

  private async loadClaimRequests(): Promise<void> {
    const raw = await this.readRaw('account-claim-requests.jsonl');
    this.claimRequests = parseJsonl(raw, AccountClaimRequestSchema, 'id');
  }

  private async loadPasswordTokens(): Promise<void> {
    const raw = await this.readRaw('password-tokens.jsonl');
    this.passwordTokens = parseJsonl(raw, PasswordTokenSchema, 'tokenHash');
  }

  private async loadGrantSecrets(): Promise<void> {
    const raw = await this.readRaw('agent-grant-secrets.jsonl');
    this.grantSecrets = parseJsonl(raw, AgentGrantSecretSchema, 'grantId');
  }

  private rebuildIndices(): void {
    this.indices.byEmail.clear();
    this.indices.byUnsubscribeToken.clear();
    this.indices.bySlackUserId.clear();
    this.grantIdByHash.clear();
    for (const secret of this.grantSecrets.values()) this.grantIdByHash.set(secret.tokenHash, secret.grantId);

    for (const profile of this.profiles.values()) {
      this.indices.byEmail.set(profile.email.toLowerCase(), profile.personId);
      const token = profile.newsletter?.unsubscribeToken;
      if (token) {
        this.indices.byUnsubscribeToken.set(token, profile.personId);
      }
      if (profile.slack) {
        this.indices.bySlackUserId.set(slackKey(profile.slack.teamId, profile.slack.userId), profile.personId);
      }
    }
  }

  async getProfile(personId: string): Promise<PrivateProfile | null> {
    return this.profiles.get(personId) ?? null;
  }

  peekProfile(personId: string): PrivateProfile | null {
    return this.profiles.get(personId) ?? null;
  }

  async putProfile(profile: PrivateProfile): Promise<void> {
    const parsed = PrivateProfileSchema.parse(profile);
    this.profiles.set(parsed.personId, parsed);
    this.rebuildIndices();
    await this.flushProfiles();
  }

  async deleteProfile(personId: string): Promise<void> {
    this.profiles.delete(personId);
    this.rebuildIndices();
    await this.flushProfiles();
  }

  async findPersonIdByEmail(email: string): Promise<string | null> {
    return this.indices.byEmail.get(email.toLowerCase()) ?? null;
  }

  findPersonIdBySlackUser(teamId: string, userId: string): string | null {
    return this.indices.bySlackUserId.get(slackKey(teamId, userId)) ?? null;
  }

  async *listAllProfiles(): AsyncIterable<PrivateProfile> {
    for (const profile of this.profiles.values()) {
      yield profile;
    }
  }

  async getLegacyPassword(personId: string): Promise<LegacyPasswordCredential | null> {
    return this.legacyPasswords.get(personId) ?? null;
  }

  async putLegacyPassword(cred: LegacyPasswordCredential): Promise<void> {
    const parsed = LegacyPasswordCredentialSchema.parse(cred);
    this.legacyPasswords.set(parsed.personId, parsed);
    await this.flushLegacyPasswords();
  }

  async deleteLegacyPassword(personId: string): Promise<void> {
    this.legacyPasswords.delete(personId);
    await this.flushLegacyPasswords();
  }

  async countLegacyPasswords(): Promise<number> {
    return this.legacyPasswords.size;
  }

  async getPasswordToken(tokenHash: string): Promise<PasswordToken | null> {
    return this.passwordTokens.get(tokenHash) ?? null;
  }

  async putPasswordToken(token: PasswordToken): Promise<void> {
    const parsed = PasswordTokenSchema.parse(token);
    this.passwordTokens.set(parsed.tokenHash, parsed);
    await this.flushPasswordTokens();
  }

  async deletePasswordToken(tokenHash: string): Promise<void> {
    this.passwordTokens.delete(tokenHash);
    await this.flushPasswordTokens();
  }

  async getClaimRequest(requestId: string): Promise<AccountClaimRequest | null> {
    return this.claimRequests.get(requestId) ?? null;
  }

  async putClaimRequest(req: AccountClaimRequest): Promise<void> {
    const parsed = AccountClaimRequestSchema.parse(req);
    this.claimRequests.set(parsed.id, parsed);
    await this.flushClaimRequests();
  }

  async listOpenClaimRequests(): Promise<AccountClaimRequest[]> {
    return [...this.claimRequests.values()].filter((r) => r.status === 'open');
  }

  async listAllClaimRequests(): Promise<AccountClaimRequest[]> {
    return [...this.claimRequests.values()];
  }

  getGrantSecretByHash(tokenHash: string): AgentGrantSecret | null {
    const grantId = this.grantIdByHash.get(tokenHash);
    return grantId ? (this.grantSecrets.get(grantId) ?? null) : null;
  }

  getGrantSecret(grantId: string): AgentGrantSecret | null {
    return this.grantSecrets.get(grantId) ?? null;
  }

  async putGrantSecret(secret: AgentGrantSecret): Promise<void> {
    const parsed = AgentGrantSecretSchema.parse(secret);
    this.grantSecrets.set(parsed.grantId, parsed);
    this.grantIdByHash.set(parsed.tokenHash, parsed.grantId);
    await this.flushGrantSecrets();
  }

  async readBlob(key: string): Promise<string | null> {
    return this.readRaw(key);
  }

  async writeBlob(key: string, content: string): Promise<void> {
    return this.writeRaw(key, content);
  }

  async transact<T>(handler: (tx: PrivateStoreTx) => Promise<T>): Promise<T> {
    // Snapshot current state so we can roll back if the handler throws
    const profilesSnapshot = new Map(this.profiles);
    const legacySnapshot = new Map(this.legacyPasswords);
    const claimRequestsSnapshot = new Map(this.claimRequests);
    const passwordTokensSnapshot = new Map(this.passwordTokens);
    const grantSecretsSnapshot = new Map(this.grantSecrets);

    // Staged mutations applied only in-memory during the handler
    const stagedProfilePuts: Map<string, PrivateProfile> = new Map();
    const stagedProfileDeletes: Set<string> = new Set();
    const stagedLegacyPuts: Map<string, LegacyPasswordCredential> = new Map();
    const stagedLegacyDeletes: Set<string> = new Set();
    const stagedClaimRequestPuts: Map<string, AccountClaimRequest> = new Map();
    const stagedPersonPurges: Set<string> = new Set();
    const stagedGrantSecretPuts: Map<string, AgentGrantSecret> = new Map();

    const tx: PrivateStoreTx = {
      putProfile: (profile) => {
        const parsed = PrivateProfileSchema.parse(profile);
        stagedProfilePuts.set(parsed.personId, parsed);
        stagedProfileDeletes.delete(parsed.personId);
      },
      deleteProfile: (personId) => {
        stagedProfileDeletes.add(personId);
        stagedProfilePuts.delete(personId);
      },
      putLegacyPassword: (cred) => {
        const parsed = LegacyPasswordCredentialSchema.parse(cred);
        stagedLegacyPuts.set(parsed.personId, parsed);
        stagedLegacyDeletes.delete(parsed.personId);
      },
      deleteLegacyPassword: (personId) => {
        stagedLegacyDeletes.add(personId);
        stagedLegacyPuts.delete(personId);
      },
      putClaimRequest: (req) => {
        const parsed = AccountClaimRequestSchema.parse(req);
        stagedClaimRequestPuts.set(parsed.id, parsed);
      },
      putGrantSecret: (secret) => {
        const parsed = AgentGrantSecretSchema.parse(secret);
        stagedGrantSecretPuts.set(parsed.grantId, parsed);
      },
      deletePersonData: (personId) => {
        stagedPersonPurges.add(personId);
        stagedProfilePuts.delete(personId);
        stagedLegacyPuts.delete(personId);
        for (const [id, secret] of stagedGrantSecretPuts) {
          if (secret.personId === personId) stagedGrantSecretPuts.delete(id);
        }
      },
    };

    let result: T;
    try {
      result = await handler(tx);
    } catch (err) {
      // Handler threw: leave in-memory state unchanged
      this.profiles = profilesSnapshot;
      this.legacyPasswords = legacySnapshot;
      this.claimRequests = claimRequestsSnapshot;
      this.passwordTokens = passwordTokensSnapshot;
      this.grantSecrets = grantSecretsSnapshot;
      this.rebuildIndices();
      throw err;
    }

    // Handler succeeded — apply staged mutations
    for (const [id, profile] of stagedProfilePuts) {
      this.profiles.set(id, profile);
    }
    for (const id of stagedProfileDeletes) {
      this.profiles.delete(id);
    }
    for (const [id, cred] of stagedLegacyPuts) {
      this.legacyPasswords.set(id, cred);
    }
    for (const id of stagedLegacyDeletes) {
      this.legacyPasswords.delete(id);
    }
    for (const [id, req] of stagedClaimRequestPuts) {
      this.claimRequests.set(id, req);
    }
    for (const [id, secret] of stagedGrantSecretPuts) {
      this.grantSecrets.set(id, secret);
    }
    let grantSecretsPurged = false;
    for (const personId of stagedPersonPurges) {
      this.profiles.delete(personId);
      this.legacyPasswords.delete(personId);
      for (const [id, req] of this.claimRequests) {
        if (req.claimedPersonId === personId || req.requesterPersonId === personId) this.claimRequests.delete(id);
      }
      for (const [hash, token] of this.passwordTokens) {
        if (token.personId === personId) this.passwordTokens.delete(hash);
      }
      for (const [id, secret] of this.grantSecrets) {
        if (secret.personId === personId) {
          this.grantSecrets.delete(id);
          grantSecretsPurged = true;
        }
      }
    }
    this.rebuildIndices();

    // Flush to backend
    const flushOps: Promise<void>[] = [];
    const purging = stagedPersonPurges.size > 0;
    if (purging || stagedProfilePuts.size > 0 || stagedProfileDeletes.size > 0) {
      flushOps.push(this.flushProfiles());
    }
    if (purging || stagedLegacyPuts.size > 0 || stagedLegacyDeletes.size > 0) {
      flushOps.push(this.flushLegacyPasswords());
    }
    if (purging || stagedClaimRequestPuts.size > 0) {
      flushOps.push(this.flushClaimRequests());
    }
    if (purging) {
      flushOps.push(this.flushPasswordTokens());
    }
    if (grantSecretsPurged || stagedGrantSecretPuts.size > 0) {
      flushOps.push(this.flushGrantSecrets());
    }

    try {
      await Promise.all(flushOps);
    } catch (err) {
      // Flush failed — in-memory is ahead of storage. Restore snapshot and
      // rebuild indices. Log loudly; a reconciliation script will fix state.
      this.profiles = profilesSnapshot;
      this.legacyPasswords = legacySnapshot;
      this.claimRequests = claimRequestsSnapshot;
      this.passwordTokens = passwordTokensSnapshot;
      this.grantSecrets = grantSecretsSnapshot;
      this.rebuildIndices();
      throw new PrivateStoreError(
        'private_store_unavailable',
        'Failed to flush private store after successful transaction',
        err,
      );
    }

    return result;
  }

  protected async flushProfiles(): Promise<void> {
    const lines = [...this.profiles.values()].map((p) => JSON.stringify(p)).join('\n');
    await this.writeRaw('profiles.jsonl', lines ? lines + '\n' : '');
  }

  protected async flushLegacyPasswords(): Promise<void> {
    const lines = [...this.legacyPasswords.values()].map((p) => JSON.stringify(p)).join('\n');
    await this.writeRaw('legacy-passwords.jsonl', lines ? lines + '\n' : '');
  }

  protected async flushClaimRequests(): Promise<void> {
    const lines = [...this.claimRequests.values()].map((r) => JSON.stringify(r)).join('\n');
    await this.writeRaw('account-claim-requests.jsonl', lines ? lines + '\n' : '');
  }

  /** Tail of the queue of writes to `agent-grant-secrets.jsonl`. */
  #grantSecretsWrite: Promise<void> = Promise.resolve();

  /**
   * Write `agent-grant-secrets.jsonl`, one write at a time: `lastUsedAt`
   * updates land outside any transaction, and the filesystem backend writes
   * through one fixed temp path. Each write serializes the map as it is when
   * its turn comes, so the last write carries the latest state.
   */
  protected async flushGrantSecrets(): Promise<void> {
    const write = this.#grantSecretsWrite
      .catch(() => undefined)
      .then(async () => {
        const lines = [...this.grantSecrets.values()].map((t) => JSON.stringify(t)).join('\n');
        await this.writeRaw('agent-grant-secrets.jsonl', lines ? lines + '\n' : '');
      });
    this.#grantSecretsWrite = write;
    await write;
  }

  protected async flushPasswordTokens(): Promise<void> {
    const lines = [...this.passwordTokens.values()].map((t) => JSON.stringify(t)).join('\n');
    await this.writeRaw('password-tokens.jsonl', lines ? lines + '\n' : '');
  }
}

function parseJsonl<T>(
  raw: string | null,
  schema: { parse: (input: unknown) => T },
  keyField: 'personId' | 'id' | 'tokenHash' | 'grantId' = 'personId',
): Map<string, T> {
  const map = new Map<string, T>();
  if (!raw) return map;
  for (const line of raw.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const record = schema.parse(JSON.parse(trimmed));
    const keyed = record as Record<string, unknown>;
    map.set(keyed[keyField] as string, record);
  }
  return map;
}

export class PrivateStoreError extends Error {
  readonly code: string;
  override readonly cause: unknown;

  constructor(code: string, message: string, cause?: unknown) {
    super(message);
    this.name = 'PrivateStoreError';
    this.code = code;
    this.cause = cause;
  }
}
