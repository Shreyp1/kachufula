// Signs people in with Google, then starts the scorebook (window.KACHU, defined by the page's main script).
import { firebaseConfig } from './config.js';
import {
  initializeApp, getAuth, GoogleAuthProvider, signInWithPopup, signInWithRedirect,
  getRedirectResult, onAuthStateChanged, signOut, browserLocalPersistence, setPersistence,
} from './vendor/firebase.js';

const $ = id => document.getElementById(id);
const say = text => { $('gate-msg').textContent = text || ''; };
let started = false;

function whenAppReady(fn) { if (window.KACHU) fn(); else document.addEventListener('kachu-ready', fn, { once: true }); }
function start(session) {
  if (started) return;
  started = true;
  $('gate').hidden = true;
  $('app').hidden = false;
  whenAppReady(() => window.KACHU.start(session));
}

// Local testing only: http://localhost:8787/?dev=asha signs in as a test user (the server accepts this only with DEV_AUTH=1).
const dev = new URLSearchParams(location.search).get('dev');
if (dev && /^(localhost|127\.0\.0\.1)$/.test(location.hostname) && /^[a-z0-9]{1,20}$/i.test(dev)) {
  start({
    user: { uid: 'dev-' + dev, name: dev, email: dev + '@dev.local' },
    getToken: async () => `dev:${dev}:${dev}`,
    signOut: () => { location.href = '/'; },
  });
} else if (!firebaseConfig) {
  say('Sign-in isn’t set up yet.');
} else {
  const auth = getAuth(initializeApp(firebaseConfig));
  setPersistence(auth, browserLocalPersistence).catch(() => {});
  getRedirectResult(auth).catch(e => say(friendly(e)));

  $('sign-in').addEventListener('click', async () => {
    say('');
    const provider = new GoogleAuthProvider();
    provider.setCustomParameters({ prompt: 'select_account' });
    try {
      await signInWithPopup(auth, provider);
    } catch (e) {
      if (e && (e.code === 'auth/popup-blocked' || e.code === 'auth/operation-not-supported-in-this-environment')) await signInWithRedirect(auth, provider);
      else if (!(e && e.code === 'auth/popup-closed-by-user')) say(friendly(e));
    }
  });

  onAuthStateChanged(auth, user => {
    if (!user) {
      if (started) { location.reload(); return; }
      $('sign-in').hidden = false; $('sign-in').disabled = false; say('');
      return;
    }
    start({
      user: { uid: user.uid, name: user.displayName || '', email: user.email || '', photo: user.photoURL || '' },
      getToken: () => user.getIdToken(),
      signOut: () => signOut(auth),
    });
  });
}

function friendly(e) {
  const code = e && e.code;
  if (code === 'auth/unauthorized-domain') return 'This address isn’t allowed to sign in yet.';
  if (code === 'auth/network-request-failed') return 'Couldn’t reach Google. Check your connection.';
  return 'Sign-in didn’t work. Try again.';
}
