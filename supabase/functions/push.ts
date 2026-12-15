// Oramia · Edge Function "push": invia notifiche FCM (Firebase Cloud Messaging, API v1).
// Chiamata dai trigger del database (pg_net) con body { evento, salone_id?, titolo, testo, dati? }.
// Segreti richiesti: FCM_SA = JSON del service account Firebase (intero file). Verify JWT: OFF (controlla PUSH_SECRET).
import { createClient } from "npm:@supabase/supabase-js@2";
import { SignJWT, importPKCS8 } from "npm:jose@5";
const URL_ = Deno.env.get("SUPABASE_URL")!, SRK = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const SA = JSON.parse(Deno.env.get("FCM_SA") || "{}"), SECRET = Deno.env.get("PUSH_SECRET") || "";
const json = (o: unknown, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { "content-type": "application/json" } });
let cached: { tok: string; exp: number } | null = null;
async function accessToken() {
  if (cached && cached.exp > Date.now() + 60000) return cached.tok;
  const key = await importPKCS8(SA.private_key, "RS256");
  const jwt = await new SignJWT({ scope: "https://www.googleapis.com/auth/firebase.messaging" })
    .setProtectedHeader({ alg: "RS256" }).setIssuer(SA.client_email).setAudience("https://oauth2.googleapis.com/token")
    .setIssuedAt().setExpirationTime("1h").sign(key);
  const r = await fetch("https://oauth2.googleapis.com/token", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: jwt }) });
  const j = await r.json(); if (!j.access_token) throw new Error("token FCM: " + JSON.stringify(j));
  cached = { tok: j.access_token, exp: Date.now() + (j.expires_in || 3600) * 1000 }; return cached.tok;
}
Deno.serve(async (req: Request) => {
  if (req.method !== "POST") return json({ error: "POST" }, 405);
  if (SECRET && req.headers.get("x-push-secret") !== SECRET) return json({ error: "non autorizzato" }, 401);
  if (!SA.private_key) return json({ error: "FCM_SA non configurato" }, 500);
  const b = await req.json().catch(() => ({}));
  const admin = createClient(URL_, SRK, { auth: { persistSession: false } });
  // destinatari: app 'pro' del salone (titolari + operatori) oppure app 'admin' (tutti gli amministratori)
  let q = admin.from("dispositivi").select("token, user_id, app");
  if (b.app === "admin") q = q.eq("app", "admin");
  else {
    const { data: u } = await admin.from("utenti_salone").select("user_id").eq("salone_id", b.salone_id);
    const ids = (u || []).map((x: any) => x.user_id); if (!ids.length) return json({ ok: true, sent: 0 });
    q = q.eq("app", "pro").in("user_id", ids);
  }
  const { data: dev } = await q; if (!dev?.length) return json({ ok: true, sent: 0 });
  const tok = await accessToken(); let sent = 0; const dead: string[] = [];
  for (const d of dev) {
    const r = await fetch(`https://fcm.googleapis.com/v1/projects/${SA.project_id}/messages:send`, { method: "POST",
      headers: { authorization: "Bearer " + tok, "content-type": "application/json" },
      body: JSON.stringify({ message: { token: d.token, notification: { title: b.titolo, body: b.testo },
        data: Object.fromEntries(Object.entries(b.dati || {}).map(([k, v]) => [k, String(v)])),
        android: { priority: "high", notification: { channel_id: "oramia", sound: "default" } } } }) });
    if (r.ok) sent++; else { const e = await r.text(); if (/UNREGISTERED|NOT_FOUND|INVALID_ARGUMENT/.test(e)) dead.push(d.token); }
  }
  if (dead.length) await admin.from("dispositivi").delete().in("token", dead);
  return json({ ok: true, sent, rimossi: dead.length });
});
