import { firebaseConfig } from './config.js';
import {
  initializeApp, getAuth, GoogleAuthProvider, signInWithPopup, signInWithRedirect,
  getRedirectResult, onAuthStateChanged, signOut, browserLocalPersistence, setPersistence,
} from './vendor/firebase.js';

const $ = id => document.getElementById(id);
const msg = text => { $('msg').textContent = text || ''; };
const mark = (id, state, text) => { const el = $(id); el.className = state; el.textContent = text; };

if (!firebaseConfig) {
  msg('Sign-in isn’t set up yet.');
} else {
  const auth = getAuth(initializeApp(firebaseConfig));
  setPersistence(auth, browserLocalPersistence).catch(() => {});
  getRedirectResult(auth).catch(e => msg(friendly(e)));
  $('sign-in').disabled = false;

  $('sign-in').addEventListener('click', async () => {
    msg('');
    const provider = new GoogleAuthProvider();
    provider.setCustomParameters({ prompt: 'select_account' });
    try {
      await signInWithPopup(auth, provider);
    } catch (e) {
      // Some phones block pop-ups; fall back to a full-page sign-in.
      if (e && (e.code === 'auth/popup-blocked' || e.code === 'auth/operation-not-supported-in-this-environment')) {
        await signInWithRedirect(auth, provider);
      } else if (!(e && e.code === 'auth/popup-closed-by-user')) {
        msg(friendly(e));
      }
    }
  });
  $('sign-out').addEventListener('click', () => signOut(auth));

  onAuthStateChanged(auth, async user => {
    $('signed-out').hidden = !!user;
    $('signed-in').hidden = !user;
    if (!user) return;
    $('name').textContent = user.displayName || 'Signed in';
    $('email').textContent = user.email || '';
    const av = $('av');
    av.textContent = '';
    if (user.photoURL && /^https:\/\//.test(user.photoURL)) {
      const img = document.createElement('img'); img.src = user.photoURL; img.alt = ''; img.referrerPolicy = 'no-referrer'; av.append(img);
    } else av.textContent = (user.displayName || '?').trim().charAt(0).toUpperCase();

    mark('c-server', 'no', '…'); mark('c-db', 'no', '…');
    try {
      const token = await user.getIdToken();
      const res = await fetch('/api/me', { headers: { authorization: 'Bearer ' + token } });
      const body = await res.json().catch(() => ({}));
      if (res.ok) {
        mark('c-server', 'ok', '✓');
        mark('c-db', body.database ? 'ok' : 'no', body.database ? '✓' : 'Not yet');
      } else {
        mark('c-server', 'bad', body.error === 'not_configured' ? 'Not set up' : '✕');
        mark('c-db', 'no', '–');
      }
    } catch {
      mark('c-server', 'bad', '✕');
      msg('Couldn’t reach the server. Check your connection.');
    }
  });
}

function friendly(e) {
  const code = e && e.code;
  if (code === 'auth/unauthorized-domain') return 'This address isn’t allowed to sign in yet. Add it under Firebase > Authentication > Settings > Authorized domains.';
  if (code === 'auth/network-request-failed') return 'Couldn’t reach Google. Check your connection.';
  return 'Sign-in didn’t work. Try again.';
}
