import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPair, SignJWT, exportJWK, createLocalJWKSet } from 'jose';
import { verifyFirebaseToken } from '../src/auth.js';

const PROJECT = 'kachufula-test';

async function setup() {
  const { publicKey, privateKey } = await generateKeyPair('RS256');
  const jwk = { ...(await exportJWK(publicKey)), kid: 'k1', alg: 'RS256' };
  const keys = createLocalJWKSet({ keys: [jwk] });
  const sign = (claims, opts = {}) => {
    let jwt = new SignJWT({ name: 'Asha', email: 'asha@example.com', picture: 'https://x/y.png', ...claims })
      .setProtectedHeader({ alg: 'RS256', kid: 'k1' })
      .setIssuer(opts.iss ?? `https://securetoken.google.com/${PROJECT}`)
      .setAudience(opts.aud ?? PROJECT)
      .setSubject(opts.sub ?? 'uid-123')
      .setIssuedAt()
      .setExpirationTime(opts.exp ?? '1h');
    return jwt.sign(opts.key ?? privateKey);
  };
  return { keys, sign };
}

test('accepts a valid token and returns the user', async () => {
  const { keys, sign } = await setup();
  const user = await verifyFirebaseToken(await sign({}), PROJECT, keys);
  assert.deepEqual(user, { uid: 'uid-123', name: 'Asha', email: 'asha@example.com', photo: 'https://x/y.png' });
});

test('rejects a token for another Firebase project', async () => {
  const { keys, sign } = await setup();
  await assert.rejects(verifyFirebaseToken(await sign({}, { aud: 'someone-else' }), PROJECT, keys));
  await assert.rejects(verifyFirebaseToken(await sign({}, { iss: 'https://securetoken.google.com/someone-else' }), PROJECT, keys));
});

test('rejects an expired token', async () => {
  const { keys, sign } = await setup();
  await assert.rejects(verifyFirebaseToken(await sign({}, { exp: Math.floor(Date.now() / 1000) - 60 }), PROJECT, keys));
});

test('rejects a token signed with a different key', async () => {
  const { keys, sign } = await setup();
  const other = await generateKeyPair('RS256');
  await assert.rejects(verifyFirebaseToken(await sign({}, { key: other.privateKey }), PROJECT, keys));
});

test('rejects garbage', async () => {
  const { keys } = await setup();
  await assert.rejects(verifyFirebaseToken('not-a-token', PROJECT, keys));
});
