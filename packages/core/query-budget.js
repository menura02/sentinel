/**
 * Counting D1 queries. The free plan allows 50 D1 queries per Worker
 * invocation; a batch() counts as one, whatever its size. The tick runs on a
 * counting wrapper, so it can stop starting jobs before the limit is reached.
 */

/** D1 queries one invocation may make on the free plan. */
export const QUERY_LIMIT = 50;

/** The wrapped statement behind each counting statement. */
const INNER = Symbol('statement');

/**
 * Wraps a D1 binding so every query is counted. A query counts when it is
 * sent, also when it then fails.
 * @param {D1Database} db
 * @returns {{ db: D1Database, used: () => number }}
 */
export function countQueries(db) {
  let used = 0;
  /** @param {any} statement */
  const wrap = (statement) => ({
    [INNER]: statement,
    /** @param {...unknown} values */
    bind: (...values) => wrap(statement.bind(...values)),
    /** @param {...any} args */
    first: (...args) => (used++, statement.first(...args)),
    all: () => (used++, statement.all()),
    run: () => (used++, statement.run()),
  });
  const counting = {
    /** @param {string} sql */
    prepare: (sql) => wrap(db.prepare(sql)),
    /** @param {any[]} statements */
    batch: (statements) => (used++, db.batch(statements.map((s) => s[INNER] ?? s))),
  };
  return { db: /** @type {any} */ (counting), used: () => used };
}
