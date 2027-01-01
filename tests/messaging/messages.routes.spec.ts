import { randomUUID } from 'node:crypto';
import request from 'supertest';
import app from '@/app';
import { swaggerDocument } from '@/config/swagger';

describe('Private messages', () => {
  it('requires a session for every operation', async () => {
    const path = '/api/conversations/' + randomUUID() + '/messages';
    const item = path + '/' + randomUUID();
    await request(app).post(path).send({ content: 'Hello' }).expect(401);
    await request(app).get(path).expect(401);
    await request(app).get(item).expect(401);
    await request(app).delete(item).expect(401);
  });

  it('documents the delay before starting a conversation or sending again', () => {
    const paths = swaggerDocument.paths;
    for (const operation of [
      paths['/api/conversations'].post,
      paths['/api/conversations/{id}/messages'].post,
    ]) {
      const limited = operation.responses[429];
      expect(limited.headers['Retry-After'].schema.minimum).toBe(1);
      expect(
        limited.content['application/json'].schema.properties.retryAfterSeconds,
      ).toEqual(limited.headers['Retry-After'].schema);
    }
  });

  it('documents the inbox and authentication on all routes, and the retry key on send', () => {
    const paths = swaggerDocument.paths;
    const collection = paths['/api/conversations/{id}/messages'];
    const item = paths['/api/conversations/{id}/messages/{messageId}'];
    for (const operation of [
      collection.post,
      collection.get,
      item.get,
      item.delete,
    ]) {
      expect(operation.security).toEqual([{ bearerAuth: [] }]);
      expect(operation.parameters).toContainEqual(
        expect.objectContaining({ name: 'role', required: true }),
      );
    }
    expect(collection.post.parameters).toContainEqual(
      expect.objectContaining({
        name: 'Idempotency-Key',
        in: 'header',
        required: true,
      }),
    );
  });
});
