/**
 * A minimal in-memory stand-in for a Cloudflare D1 binding, backed by node:sqlite.
 * It implements the subset of the D1 API that Sentinel uses: prepare, bind, first,
 * all, run and batch. All migrations in migrations/ are applied in order.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

const migrationsDir = new URL('../migrations/', import.meta.url);

class Statement {
  /**
   * @param {DatabaseSync} db
   * @param {string} sql
   * @param {unknown[]} [params]
   */
  constructor(db, sql, params = []) {
    this.db = db;
    this.sql = sql;
    this.params = params;
  }

  /** @param {...unknown} params */
  bind(...params) {
    // D1 binds an ArrayBuffer as a BLOB; node:sqlite needs a typed array.
    return new Statement(this.db, this.sql, params.map((p) => (p instanceof ArrayBuffer ? new Uint8Array(p) : p)));
  }

  /** @param {string} [column] */
  async first(column) {
    const row = this.db.prepare(this.sql).get(...this.params) ?? null;
    if (row && column) return row[column];
    return row;
  }

  async all() {
    return { results: this.db.prepare(this.sql).all(...this.params), success: true };
  }

  async run() {
    return this.runSync();
  }

  runSync() {
    const stmt = this.db.prepare(this.sql);
    if (/^\s*(SELECT|WITH)\b|\bRETURNING\b/i.test(this.sql)) {
      const results = stmt.all(...this.params);
      return { success: true, results, meta: { changes: results.length } };
    }
    const info = stmt.run(...this.params);
    return { success: true, results: [], meta: { changes: Number(info.changes), last_row_id: Number(info.lastInsertRowid) } };
  }
}

/** Creates a fresh in-memory database with every migration applied. */
export function createTestD1() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  for (const file of readdirSync(migrationsDir).filter((f) => f.endsWith('.sql')).sort()) {
    db.exec(readFileSync(new URL(file, migrationsDir), 'utf8'));
  }
  return {
    raw: db,
    /** @param {string} sql */
    prepare(sql) {
      return new Statement(db, sql);
    },
    /** @param {Statement[]} statements */
    async batch(statements) {
      db.exec('BEGIN');
      try {
        const results = statements.map((s) => s.runSync());
        db.exec('COMMIT');
        return results;
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
    },
  };
}
