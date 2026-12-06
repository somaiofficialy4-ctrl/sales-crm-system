import { describe, it, expect } from 'vitest';
import request from 'supertest';
import { createApp } from '../../src/server/app';
import { openDatabase } from '../../src/server/database/index';

describe('Health endpoint', () => {
  it('returns status ok', async () => {
    const db = openDatabase(':memory:');

    try {
      const response = await request(createApp(db))
        .get('/api/health');

      expect(response.status).toBe(200);
      expect(response.body.status).toBe('ok');
    } finally {
      db.close();
    }
  });
});
