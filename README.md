# Kachufula

Play and score the card game Judgement (Kachuful) with friends: live online tables, a shared scorebook, leaderboards and insights.

Runs free on Cloudflare: a Worker serves the app and its API, each live game runs on its own Durable Object, and the scorebook lives in a D1 database. Google sign-in is handled by Firebase Authentication.

## Layout

| Path | What it is |
| --- | --- |
| `src/worker.js` | The Worker: API routes, serves the app |
| `src/api.js` | Scorebook API: who can see and change each party, player and game; import |
| `src/schema.js` | Creates and upgrades the database tables on first use |
| `src/auth.js` | Checks Firebase sign-in tokens |
| `migrations/` | Scorebook database tables (D1), applied by `src/schema.js` |
| `public/index.html` | The app: scorebook, parties, leaderboards, insights |
| `public/boot.js` | Google sign-in, then starts the app |
| `public/config.js` | Firebase web config (public settings) |
| `client/firebase.js` | Source for the bundled sign-in library in `public/vendor/` |
| `test/` | Tests (`npm test`) |

## Setup

1. **Cloudflare:** Workers & Pages > Create > Import a repository > pick this repo. Keep the defaults (deploy command `npx wrangler deploy`). Every push to `main` deploys.
2. **Database:** Storage & Databases > D1 > Create, named `kachufula`, and put its id into the `d1_databases` block in `wrangler.jsonc`. The Worker creates and upgrades the tables itself on its first request (`src/schema.js`), so the deploy command stays `npx wrangler deploy`.
3. **Sign-in:** in a Firebase project, Authentication > Sign-in method > enable Google; Settings > Authorized domains > add the app's `workers.dev` address. Put the web config in `public/config.js` and the project id in `FIREBASE_PROJECT_ID` in `wrangler.jsonc`.

## Develop

```sh
npm install
npm test
echo DEV_AUTH=1 > .dev.vars   # local only: lets http://localhost:8787/?dev=asha sign in as a test user
npx wrangler dev
```
