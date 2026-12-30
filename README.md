# Personal Finance Management System — Frontend PWA

Offline-first Progressive Web App built with **React + TypeScript + Vite (`vite-plugin-pwa`) + Dexie.js + Tailwind CSS v4**, implementing **Phase 1** of the Personal Finance Management System:

- Full client-side **IndexedDB** schema (7 domain tables + `syncOutbox` + `syncMeta`).
- Transactional local mutations with instant UI responsiveness (`< 100 ms`).
- Event-driven batch delta **SyncEngine** (`POST /api/v1/sync`) triggered on launch, window focus/visibility, 10s idle debounce, network reconnection, and manual **Sync Now**.
- Persistent sync status badge (*Synced*, *X pending changes*, *Syncing...*, *Offline*, *Sync error*).
- Auth screens (Register, Login, Forgot Password, Reset Password) with offline session continuation and immediate **auto-wipe of IndexedDB on logout**.
- Installable PWA manifest & Workbox Service Worker caching.
- Ready for **Netlify** deployment via `netlify.toml`.

## Local Development

```bash
cp .env.example .env
npm install
npm run dev
```

## Tests & Build

```bash
npm test -- --run
npm run build
```

## Deploying to Netlify

This repository includes `netlify.toml` configured for Vite + React Router + PWA:

1. In Netlify, go to **Add new site → Import an existing project** and connect `adhes14/personal-finance-frontend` (branch `main`).
   - Netlify will automatically detect `netlify.toml` (`npm run build`, publish directory `dist`, Node `22`, `VITE_BASE_PATH=/`).
2. In **Site configuration → Environment variables**, add:
   - `VITE_API_BASE_URL` = your Railway backend URL (e.g. `https://<your-service>.up.railway.app`)
3. Deploy the site.

`netlify.toml` also configures:
- SPA fallback redirect (`/* → /index.html` with status `200`).
- No-cache revalidation headers for `index.html`, `sw.js`, `registerSW.js`, and `manifest.webmanifest`, plus immutable caching for `/assets/*`.
