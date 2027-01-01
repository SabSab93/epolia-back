import { randomUUID } from 'node:crypto';
import request from 'supertest';
import app from '@/app';
import { swaggerDocument } from '@/config/swagger';

const path = '/api/conversations';

describe('Conversations', () => {
  it('requires a session before opening, listing or reading a conversation', async () => {
    await request(app).post(path).send({ studentId: randomUUID() }).expect(401);
    await request(app).get(path).expect(401);
    await request(app)
      .get(path + '/' + randomUUID())
      .expect(401);
  });

  it('documents all three operations as authenticated', () => {
    const paths = swaggerDocument.paths;
    const security = [{ bearerAuth: [] }];
    expect(paths[path].post.security).toEqual(security);
    expect(paths[path].get.security).toEqual(security);
    expect(paths[path + '/{id}'].get.security).toEqual(security);
  });
});
