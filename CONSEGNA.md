# Oramia · passaggio consegne per lo sviluppo

## Struttura
- `index.html` — l'intera applicazione (vetrina, pagine saloni, pannello titolare, Pannello Oramia, app). Un solo file: HTML + CSS + JS.
  - `window.ORAMIA_APP` = 'clienti' | 'pro' | 'admin' decide quale app è (iniettato dalle app native da `sync-www.js`).
  - LIVE = usa Supabase; senza `?live` e su localhost gira in demo con dati di esempio (localStorage).
- `tgs.png`, `icon-*.png`, `manifest.webmanifest`, `404.html` — asset del sito/PWA.
- `app/`, `app-clienti/`, `app-admin/` — progetti Capacitor (Android) di Oramia Pro, Oramia, Oramia Admin.
  `npm install && npm run sync` copia `index.html` in `www/` e genera il progetto Android; `google-services.json` abilita le notifiche (Firebase).
- `.github/workflows/android.yml` — compila i 3 APK a ogni push su `main` e li pubblica nella release `apk`.
  `.github/keys/debug.keystore` — chiave di firma di test (per lo store serve una chiave di rilascio).
- `supabase/schema.sql` — tutto il database (tabelle, RLS, funzioni RPC, trigger), in versioni progressive v1…v12.
- `supabase/functions/*.ts` — Edge Functions: `look` (AI Prova il look, Gemini), `crea-accesso` (creazione accessi titolari/operatori), `push` (notifiche FCM), `wa` (WhatsApp, da deployare).
- `FIREBASE.md` — notifiche push.

## Servizi esterni
Supabase (progetto ORAMIA, EU) · GitHub `danielelupitgs/oramia` · Firebase `oramia-6ac82` (account oramia.app@gmail.com) · Google AI Studio (chiave Gemini, segreto `API GOOGLE`) · Keliweb (dominio oramia.it).
I segreti (service role, chiavi API, service account) stanno SOLO nei Secrets di Supabase: non sono nel codice.

## Sicurezza
- Chiave `sb_publishable_…` nel codice: pubblica per design. Ogni dato è protetto da RLS e da funzioni `security definer`.
- `is_admin()` richiede sessione con 2FA (aal2) se l'admin ha un fattore TOTP attivo.
- Le app Pro/Admin chiedono la password a ogni apertura; sessioni separate per app (`storageKey`).
