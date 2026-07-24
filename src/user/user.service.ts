import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import Database from 'better-sqlite3';
import * as path from 'path';
import * as fs from 'fs';
import {
  UserAccount,
  UserOnboardingState,
  ChatHistoryTurn,
} from './interfaces/user-account.interface';

@Injectable()
export class UserService implements OnModuleInit {
  private readonly logger = new Logger(UserService.name);
  private db!: Database.Database;

  onModuleInit() {
    const dataDir = path.resolve(process.cwd(), 'data');
    if (!fs.existsSync(dataDir)) {
      fs.mkdirSync(dataDir, { recursive: true });
    }

    const dbPath = path.join(dataDir, 'inkstead.sqlite');
    this.db = new Database(dbPath);
    this.logger.log(`SQLite database initialized at: ${dbPath}`);

    this.initTables();
  }

  private initTables() {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS user_accounts (
        phone TEXT PRIMARY KEY,
        name TEXT,
        state TEXT DEFAULT 'AWAITING_NAME',
        is_registered INTEGER DEFAULT 0,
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
  }

  getAccount(phone: string): UserAccount | null {
    const row = this.db
      .prepare('SELECT * FROM user_accounts WHERE phone = ?')
      .get(phone) as any;

    if (!row) return null;

    return {
      phone: row.phone,
      name: row.name ?? undefined,
      state: row.state as UserOnboardingState,
      isRegistered: Boolean(row.is_registered),
      preferredBrands: JSON.parse(row.preferred_brands ?? '[]'),
      preferredCategories: JSON.parse(row.preferred_categories ?? '[]'),
      sizePreference: row.size_preference ?? undefined,
      location: row.location ?? undefined,
      createdAt: row.created_at,
      lastActiveAt: row.last_active_at,
    };
  }

  createOrGetAccount(phone: string): UserAccount {
    const existing = this.getAccount(phone);
    if (existing) {
      this.db
        .prepare('UPDATE user_accounts SET last_active_at = ? WHERE phone = ?')
        .run(Date.now(), phone);
      return { ...existing, lastActiveAt: Date.now() };
    }

    const now = Date.now();
    this.db
      .prepare(
        `INSERT INTO user_accounts (phone, state, is_registered, preferred_brands, preferred_categories, created_at, last_active_at)
         VALUES (?, 'AWAITING_NAME', 0, '[]', '[]', ?, ?)`,
      )
      .run(phone, now, now);

    return {
      phone,
      state: 'AWAITING_NAME',
      isRegistered: false,
      preferredBrands: [],
      preferredCategories: [],
      createdAt: now,
      lastActiveAt: now,
    };
  }

  updateAccount(phone: string, updates: Partial<UserAccount>): UserAccount {
    const current = this.createOrGetAccount(phone);

    const name = updates.name !== undefined ? updates.name : current.name;
    const state = updates.state !== undefined ? updates.state : current.state;
    const isRegistered =
      updates.isRegistered !== undefined
        ? updates.isRegistered
        : current.isRegistered;
    const preferredBrands = JSON.stringify(
      updates.preferredBrands ?? current.preferredBrands,
    );
    const preferredCategories = JSON.stringify(
      updates.preferredCategories ?? current.preferredCategories,
    );
    const sizePreference =
      updates.sizePreference !== undefined
        ? updates.sizePreference
        : current.sizePreference;
    const location =
      updates.location !== undefined ? updates.location : current.location;
    const lastActiveAt = Date.now();

    this.db
      .prepare(
        `UPDATE user_accounts SET
          name = ?,
          state = ?,
          is_registered = ?,
          preferred_brands = ?,
          preferred_categories = ?,
          size_preference = ?,
          location = ?,
          last_active_at = ?
         WHERE phone = ?`,
      )
      .run(
        name ?? null,
        state,
        isRegistered ? 1 : 0,
        preferredBrands,
        preferredCategories,
        sizePreference ?? null,
        location ?? null,
        lastActiveAt,
        phone,
      );

    return this.getAccount(phone)!;
  }

  addChatTurn(phone: string, role: 'user' | 'assistant', content: string): void {
    const now = Date.now();
    this.db
      .prepare(
        'INSERT INTO conversation_history (phone, role, content, timestamp) VALUES (?, ?, ?, ?)',
      )
      .run(phone, role, content, now);
  }

  getChatHistory(phone: string, limit = 10): ChatHistoryTurn[] {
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
  }
}
