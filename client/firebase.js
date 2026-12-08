// Bundled into public/vendor/firebase.js by `npm run build:client`.
// Only sign-in is used from Firebase; all game data lives on Cloudflare.
export { initializeApp } from 'firebase/app';
export {
  getAuth,
  GoogleAuthProvider,
  signInWithPopup,
  signInWithRedirect,
  getRedirectResult,
  onAuthStateChanged,
  signOut,
  browserLocalPersistence,
  setPersistence,
} from 'firebase/auth';
