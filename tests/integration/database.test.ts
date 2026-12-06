import { describe, it, expect } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';

import { openDatabase } from '../../src/server/database/index';
import { createApp } from '../../src/server/app';

describe('SQLite database', () => {
  it('applies migration version one', () => {
    const db = openDatabase(':memory:');

    try {
      const version = db.prepare(
        'PRAGMA user_version'
      ).get();

      expect(version?.user_version).toBe(1);
    } finally {
      db.close();
    }
  });

  it('enables foreign key enforcement', () => {
    const db = openDatabase(':memory:');

    try {
      const result = db.prepare(
        'PRAGMA foreign_keys'
      ).get();

      expect(result?.foreign_keys).toBe(1);

      expect(() => db.prepare(`
        INSERT INTO sessions
          (token_hash, user_id, csrf_token, expires_at)
        VALUES (?, ?, ?, ?)
      `).run('test', 'missing-user', 'test', Date.now()))
        .toThrow();
    } finally {
      db.close();
    }
  });

  it('preserves users and sessions after reopening database', async () => {
    const directory = mkdtempSync(
      join(tmpdir(), 'sales-crm-test-')
    );

    const path = join(directory, 'test.sqlite');
    let db = openDatabase(path);

    const credentials = {
      email: 'persistence@example.test',
      password: 'Synthetic-Persistence-2026'
    };

    try {
      const app = createApp(db);

      const setup = await request(app)
        .post('/api/auth/setup')
        .set('Origin', 'http://127.0.0.1:5173')
        .send(credentials);

      expect(setup.status).toBe(201);

      const login = await request(app)
        .post('/api/auth/login')
        .set('Origin', 'http://127.0.0.1:5173')
        .send(credentials);

      expect(login.status).toBe(200);

      const cookie = String(
        login.headers['set-cookie']
      ).split(';')[0];

      db.close();
      db = openDatabase(path);

      const reopened = createApp(db);

      const response = await request(reopened)
        .get('/api/auth/me')
        .set('Cookie', cookie);

      expect(response.status).toBe(200);
      expect(response.body.email).toBe(credentials.email);

      const integrity = db.prepare(
        'PRAGMA integrity_check'
      ).get();

      expect(integrity?.integrity_check).toBe('ok');

      expect(db.prepare(
        'PRAGMA foreign_key_check'
      ).all()).toEqual([]);
    } finally {
      db.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
