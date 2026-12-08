import { createRemoteJWKSet, jwtVerify } from 'jose';

/* Firebase signs its ID tokens with Google keys published here (rotated by Google; jose caches them). */
const GOOGLE_KEYS = createRemoteJWKSet(
  new URL('https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com')
);

/**
 * Checks a Firebase ID token and returns who it belongs to.
 * Throws if the token is forged, expired, or issued for another Firebase project.
 */
export async function verifyFirebaseToken(token, projectId, keys = GOOGLE_KEYS) {
  const { payload } = await jwtVerify(token, keys, {
    issuer: `https://securetoken.google.com/${projectId}`,
    audience: projectId,
    algorithms: ['RS256'],
  });
  if (typeof payload.sub !== 'string' || !payload.sub) throw new Error('token has no user');
  return {
    uid: payload.sub,
    name: typeof payload.name === 'string' ? payload.name : '',
    email: typeof payload.email === 'string' ? payload.email : '',
    photo: typeof payload.picture === 'string' ? payload.picture : '',
  };
}

/** Verifies a sign-in token; returns the user or null. */
export async function userFromToken(token, env) {
  if (typeof token !== 'string' || !token) return null;
  // Local testing only: with DEV_AUTH=1 in .dev.vars (never deployed), "dev:<uid>:<name>" signs in.
  if (env.DEV_AUTH === '1' && token.startsWith('dev:')) {
    const [, uid, name = uid] = token.split(':');
    return uid ? { uid: 'dev-' + uid, name, email: uid + '@dev.local', photo: '' } : null;
  }
  try {
    return await verifyFirebaseToken(token, env.FIREBASE_PROJECT_ID);
  } catch {
    return null;
  }
}

/** Reads "Authorization: Bearer <token>" and verifies it; returns the user or null. */
export async function userFromRequest(request, env) {
  const m = (request.headers.get('authorization') || '').match(/^Bearer\s+(.+)$/i);
  return m ? userFromToken(m[1], env) : null;
}
