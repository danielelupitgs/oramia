# Notifiche push (Firebase Cloud Messaging)

Le app Oramia Pro e Oramia Admin ricevono notifiche push tramite Firebase.
Per attivarle servono due file dal progetto Firebase "Oramia":

1. **google-services.json** (Console Firebase → Impostazioni progetto → Le tue app → Android).
   Nel progetto Firebase vanno registrate due app Android: `it.oramia.app` (Oramia Pro) e `it.oramia.admin` (Oramia Admin).
   Lo stesso file (contiene entrambe) va copiato in `app/google-services.json` e `app-admin/google-services.json`.
2. **Service account** (Impostazioni progetto → Account di servizio → Genera nuova chiave privata): il JSON va messo
   come segreto `FCM_SA` della Edge Function `push` su Supabase (Edge Functions → Secrets), insieme a `PUSH_SECRET`
   (stesso valore di `impostazioni_private.push_secret` nel database).

Senza questi file le app si compilano e funzionano, solo senza notifiche.
