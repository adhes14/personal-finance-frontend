# Personal Finance Management System — Frontend PWA

Offline-first Progressive Web App built with **React + TypeScript + Vite (`vite-plugin-pwa`) + Dexie.js + Tailwind CSS v4**, implementing **Phase 1** of the Personal Finance Management System:

- Full client-side **IndexedDB** schema (7 domain tables + `syncOutbox` + `syncMeta`).
- Transactional local mutations with instant UI responsiveness (`< 100 ms`).
- Event-driven batch delta **SyncEngine** (`POST /api/v1/sync`) triggered on launch, window focus/visibility, 10s idle debounce, network reconnection, and manual **Sync Now**.
- Persistent sync status badge (*Synced*, *X pending changes*, *Syncing...*, *Offline*, *Sync error*).
- Auth screens (Register, Login, Forgot Password, Reset Password) with offline session continuation and immediate **auto-wipe of IndexedDB on logout**.
- Installable PWA manifest & Workbox Service Worker caching.
- GitHub Actions workflow ready for **GitHub Pages** deployment.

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

## Deploying to GitHub Pages

This repository includes `.github/workflows/deploy.yml`:

1. Go to **Repository Settings → Pages** and set **Source** to **GitHub Actions**.
2. Go to **Repository Settings → Secrets and variables → Actions → Variables** and create:
   - `VITE_API_BASE_URL` = your Railway backend URL (e.g. `https://<your-service>.up.railway.app`)
3. Push to `main` (or run the workflow manually via **Actions → Deploy to GitHub Pages → Run workflow**).

The workflow builds the PWA with `VITE_BASE_PATH=/personal-finance-frontend/` and copies `dist/index.html` to `dist/404.html` for SPA route fallback.
