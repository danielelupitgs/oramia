// Oramia · Edge Function "crea-accesso": l'amministratore crea (o reimposta) l'accesso di un titolare/collaboratore con email e password.
import { createClient } from "npm:@supabase/supabase-js@2";
const URL = Deno.env.get("SUPABASE_URL")!, ANON = Deno.env.get("SUPABASE_ANON_KEY")!, SRK = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const CORS = { "access-control-allow-origin": "*", "access-control-allow-headers": "authorization, x-client-info, apikey, content-type", "access-control-allow-methods": "POST, OPTIONS" };
const json = (o: unknown, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { ...CORS, "content-type": "application/json" } });

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: CORS });
  const auth = req.headers.get("authorization") || "";
  const caller = createClient(URL, ANON, { global: { headers: { authorization: auth } }, auth: { persistSession: false } });
  const { data: isAdmin } = await caller.rpc("is_admin");
  let body: any; try { body = await req.json(); } catch { return json({ error: "Richiesta non valida" }, 400); }
  const email = String(body.email || "").trim().toLowerCase(), password = String(body.password || ""), salone = String(body.salone || ""), ruolo = body.ruolo === "operatore" ? "operatore" : "titolare";
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return json({ error: "Email non valida" }, 400);
  if (password.length < 8) return json({ error: "Password di almeno 8 caratteri" }, 400);
  if (!salone) return json({ error: "Salone mancante" }, 400);
  // un titolare può creare accessi solo per i propri collaboratori
  if (!isAdmin) {
    const { data: ruoli } = await caller.rpc("miei_ruoli");
    const ok = (ruoli || []).some((r: any) => r.salone_id === salone && r.ruolo === "titolare");
    if (!ok || ruolo !== "operatore") return json({ error: "Non autorizzato" }, 403);
  }
  const admin = createClient(URL, SRK, { auth: { persistSession: false } });
  // mai toccare un account amministratore Oramia da qui
  const { data: adm } = await admin.from("admin_oramia").select("user_id");
  if (adm?.length) {
    const { data: list0 } = await admin.auth.admin.listUsers({ page: 1, perPage: 1000 });
    const target = list0?.users?.find((u: any) => (u.email || "").toLowerCase() === email);
    if (target && adm.some((a: any) => a.user_id === target.id)) return json({ error: "Questa email appartiene a un amministratore Oramia: usa un'altra email per il titolare" }, 400);
  }
  let userId: string | null = null, existing = false;
  const { data: created, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true, user_metadata: { must_change: true } });
  if (!error) userId = created.user.id;
  else if (/already|exists|registered/i.test(error.message)) {
    const { data: list } = await admin.auth.admin.listUsers({ page: 1, perPage: 1000 });
    const ex = list?.users?.find((u: any) => (u.email || "").toLowerCase() === email);
    if (!ex) return json({ error: error.message }, 400);
    // account già esistente: lo colleghiamo al locale; la password si tocca solo se l'admin chiede esplicitamente il reset
    if (body.reset === true) {
      const { error: e2 } = await admin.auth.admin.updateUserById(ex.id, { password, email_confirm: true, user_metadata: { must_change: true } });
      if (e2) return json({ error: e2.message }, 400);
    } else existing = true;
    userId = ex.id;
  } else return json({ error: error.message }, 400);
  const { error: e3 } = await admin.from("utenti_salone").upsert({ user_id: userId, salone_id: salone, ruolo }, { onConflict: "user_id,salone_id" });
  if (e3) return json({ error: e3.message }, 400);
  return json({ ok: true, user_id: userId, email, existing });
});
