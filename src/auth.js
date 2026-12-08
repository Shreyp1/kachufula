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

/** Reads "Authorization: Bearer <token>" and verifies it; returns the user or null. */
export async function userFromRequest(request, env) {
  const m = (request.headers.get('authorization') || '').match(/^Bearer\s+(.+)$/i);
  if (!m) return null;
  try {
    return await verifyFirebaseToken(m[1], env.FIREBASE_PROJECT_ID);
  } catch {
    return null;
  }
}
