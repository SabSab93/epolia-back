import { createHash, generateKeyPairSync, randomUUID } from 'node:crypto';
import jwt from 'jsonwebtoken';

export function recordsFixture() {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
  });
  const actor = randomUUID();
  function sign(path: string, body?: object, claims: object = {}) {
    return (
      'Bearer ' +
      jwt.sign(
        {
          sub: actor,
          jti: randomUUID(),
          iss: 'epolia-admin:local',
          aud: 'epolia-back:local',
          scope: 'STUDENT_RECORDS',
          method: body ? 'PATCH' : 'GET',
          path,
          digest: createHash('sha256')
            .update(JSON.stringify(body) ?? '')
            .digest('hex'),
          exp: Math.floor(Date.now() / 1000) + 30,
          ...claims,
        },
        privateKey,
        { algorithm: 'RS256' },
      )
    );
  }
  return { actor, sign, access: { key: publicKey, target: 'local' } };
}
