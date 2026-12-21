import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';

test('node:sqlite opens an in-memory database and round-trips a row', () => {
  const db: DatabaseSync = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE t (id INTEGER PRIMARY KEY, name TEXT)');
  db.prepare('INSERT INTO t (name) VALUES (?)').run('a');
  const row = db.prepare('SELECT name FROM t').get() as { name: string };
  assert.equal(row.name, 'a');
});
