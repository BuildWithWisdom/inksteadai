import {
  UserAccount,
  UserOnboardingState,
  ChatHistoryTurn,
} from './interfaces/user-account.interface';
import { ConfigHelper } from '../common/config';

export class UserService {
  private db: any = null;
  private readonly memoryAccounts = new Map<string, UserAccount>();
  private readonly memoryHistory = new Map<string, ChatHistoryTurn[]>();
  private historyCounter = 1;

  constructor() {
    try {
      const fs = require('fs');
      const path = require('path');
      const Database = require('better-sqlite3');

      const dataDir = path.resolve(process.cwd(), 'data');
      if (!fs.existsSync(dataDir)) {
        fs.mkdirSync(dataDir, { recursive: true });
      }

      const dbPath = path.join(dataDir, 'inkstead.sqlite');
      this.db = new Database(dbPath);
      console.log(`[UserService] SQLite database initialized at: ${dbPath}`);

      this.initTables();
    } catch {
      console.warn(`[UserService] File-based SQLite not available. Using KV/in-memory store.`);
      this.db = null;
    }
  }

  private initTables() {
    if (!this.db) return;
    try {
      this.db.exec(`
        CREATE TABLE IF NOT EXISTS user_accounts (
          phone TEXT PRIMARY KEY,
          name TEXT,
          state TEXT DEFAULT 'AWAITING_NAME',
          is_registered INTEGER DEFAULT 0,
          preferred_stores TEXT DEFAULT '[]',
          preferred_brands TEXT DEFAULT '[]',
          preferred_categories TEXT DEFAULT '[]',
          size_preference TEXT,
          location TEXT,
          created_at INTEGER,
          last_active_at INTEGER
        );

        CREATE TABLE IF NOT EXISTS conversation_history (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          phone TEXT NOT NULL,
          role TEXT NOT NULL,
          content TEXT NOT NULL,
          timestamp INTEGER NOT NULL,
          FOREIGN KEY (phone) REFERENCES user_accounts(phone)
        );
      `);
    } catch (err) {
      console.warn(`[UserService] Failed to initialize SQLite tables: ${String(err)}`);
    }
  }

  private getKvNamespace(): any {
    const kv = ConfigHelper.getKv();
    return kv;
  }

  async getAccountAsync(phone: string): Promise<UserAccount | null> {
    const kv = this.getKvNamespace();
    if (kv) {
      try {
        const raw = await kv.get(`account:${phone}`);
        if (raw) {
          const parsed = JSON.parse(raw) as UserAccount;
          this.memoryAccounts.set(phone, parsed);
          return parsed;
        }
      } catch (err) {
        console.warn(`[UserService] KV getAccount error: ${String(err)}`);
      }
    }

    return this.getAccount(phone);
  }

  getAccount(phone: string): UserAccount | null {
    if (this.db) {
      try {
        const row = this.db
          .prepare('SELECT * FROM user_accounts WHERE phone = ?')
          .get(phone) as any;

        if (row) {
          return {
            phone: row.phone,
            name: row.name ?? undefined,
            state: (row.state as UserOnboardingState) ?? 'AWAITING_NAME',
            isRegistered: Boolean(row.is_registered),
            preferredStores: JSON.parse(row.preferred_stores ?? '[]'),
            preferredBrands: JSON.parse(row.preferred_brands ?? '[]'),
            preferredCategories: JSON.parse(row.preferred_categories ?? '[]'),
            sizePreference: row.size_preference ?? undefined,
            location: row.location ?? undefined,
            createdAt: row.created_at,
            lastActiveAt: row.last_active_at,
          };
        }
      } catch {
        // Fall through
      }
    }

    return this.memoryAccounts.get(phone) ?? null;
  }

  async createOrGetAccountAsync(phone: string): Promise<UserAccount> {
    const existing = await this.getAccountAsync(phone);
    if (existing) {
      return existing;
    }

    const now = Date.now();
    const newAcc: UserAccount = {
      phone,
      state: 'AWAITING_NAME',
      isRegistered: false,
      preferredStores: [],
      preferredBrands: [],
      preferredCategories: [],
      createdAt: now,
      lastActiveAt: now,
    };

    await this.saveAccountAsync(newAcc);
    return newAcc;
  }

  createOrGetAccount(phone: string): UserAccount {
    const existing = this.getAccount(phone);
    if (existing) {
      return existing;
    }

    const now = Date.now();
    const newAcc: UserAccount = {
      phone,
      state: 'AWAITING_NAME',
      isRegistered: false,
      preferredStores: [],
      preferredBrands: [],
      preferredCategories: [],
      createdAt: now,
      lastActiveAt: now,
    };

    this.saveAccount(newAcc);
    return newAcc;
  }

  async updateAccountAsync(phone: string, updates: Partial<UserAccount>): Promise<UserAccount> {
    const current = await this.createOrGetAccountAsync(phone);
    const updated: UserAccount = {
      ...current,
      ...updates,
      lastActiveAt: Date.now(),
    };

    await this.saveAccountAsync(updated);
    return updated;
  }

  updateAccount(phone: string, updates: Partial<UserAccount>): UserAccount {
    const current = this.createOrGetAccount(phone);
    const updated: UserAccount = {
      ...current,
      ...updates,
      lastActiveAt: Date.now(),
    };

    this.saveAccount(updated);
    return updated;
  }

  private async saveAccountAsync(account: UserAccount): Promise<void> {
    this.memoryAccounts.set(account.phone, account);
    this.saveAccountSqlite(account);

    const kv = this.getKvNamespace();
    if (kv) {
      try {
        await kv.put(`account:${account.phone}`, JSON.stringify(account));
      } catch (err) {
        console.warn(`[UserService] KV saveAccount error: ${String(err)}`);
      }
    }
  }

  private saveAccount(account: UserAccount): void {
    this.memoryAccounts.set(account.phone, account);
    this.saveAccountSqlite(account);
  }

  private saveAccountSqlite(account: UserAccount): void {
    if (!this.db) return;
    try {
      this.db
        .prepare(
          `INSERT OR REPLACE INTO user_accounts 
           (phone, name, state, is_registered, preferred_stores, preferred_brands, preferred_categories, size_preference, location, created_at, last_active_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          account.phone,
          account.name ?? null,
          account.state,
          account.isRegistered ? 1 : 0,
          JSON.stringify(account.preferredStores ?? []),
          JSON.stringify(account.preferredBrands ?? []),
          JSON.stringify(account.preferredCategories ?? []),
          account.sizePreference ?? null,
          account.location ?? null,
          account.createdAt,
          account.lastActiveAt,
        );
    } catch {}
  }

  async addChatTurnAsync(phone: string, role: 'user' | 'assistant', content: string): Promise<void> {
    this.addChatTurn(phone, role, content);
    const kv = this.getKvNamespace();
    if (kv) {
      try {
        const history = await this.getChatHistoryAsync(phone, 20);
        history.push({
          phone,
          role,
          content,
          timestamp: Date.now(),
        });
        await kv.put(`history:${phone}`, JSON.stringify(history.slice(-20)));
      } catch (err) {
        console.warn(`[UserService] KV addChatTurn error: ${String(err)}`);
      }
    }
  }

  addChatTurn(phone: string, role: 'user' | 'assistant', content: string): void {
    const now = Date.now();
    if (this.db) {
      try {
        this.db
          .prepare(
            'INSERT INTO conversation_history (phone, role, content, timestamp) VALUES (?, ?, ?, ?)',
          )
          .run(phone, role, content, now);
      } catch {}
    }

    const turns = this.memoryHistory.get(phone) ?? [];
    turns.push({
      id: this.historyCounter++,
      phone,
      role,
      content,
      timestamp: now,
    });
    this.memoryHistory.set(phone, turns);
  }

  async getChatHistoryAsync(phone: string, limit = 10): Promise<ChatHistoryTurn[]> {
    const kv = this.getKvNamespace();
    if (kv) {
      try {
        const raw = await kv.get(`history:${phone}`);
        if (raw) {
          const parsed = JSON.parse(raw) as ChatHistoryTurn[];
          return parsed.slice(-limit);
        }
      } catch (err) {
        console.warn(`[UserService] KV getChatHistory error: ${String(err)}`);
      }
    }

    return this.getChatHistory(phone, limit);
  }

  getChatHistory(phone: string, limit = 10): ChatHistoryTurn[] {
    if (this.db) {
      try {
        const rows = this.db
          .prepare(
            'SELECT * FROM conversation_history WHERE phone = ? ORDER BY id DESC LIMIT ?',
          )
          .all(phone, limit) as any[];

        return rows.reverse().map((r) => ({
          id: r.id,
          phone: r.phone,
          role: r.role as 'user' | 'assistant',
          content: r.content,
          timestamp: r.timestamp,
        }));
      } catch {}
    }

    const turns = this.memoryHistory.get(phone) ?? [];
    return turns.slice(-limit);
  }

  async deleteAccountAsync(phone: string): Promise<void> {
    const kv = this.getKvNamespace();
    if (kv) {
      try {
        await kv.delete(`account:${phone}`);
        await kv.delete(`history:${phone}`);
      } catch (err) {
        console.warn(`[UserService] KV deleteAccount error: ${String(err)}`);
      }
    }
    this.memoryAccounts.delete(phone);
    this.memoryHistory.delete(phone);
  }
}
