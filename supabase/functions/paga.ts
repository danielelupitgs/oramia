// Oramia · Edge Function "paga": caparra e carta a garanzia con Stripe (Payment Element, senza redirect).
// Segreto: STRIPE_SECRET (sk_test_… / sk_live_…). Verify JWT: OFF (le azioni del titolare controllano il JWT da sole).
import { createClient } from "npm:@supabase/supabase-js@2";
const SK = Deno.env.get("STRIPE_SECRET") || "", URL_ = Deno.env.get("SUPABASE_URL")!, SRK = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, ANON = Deno.env.get("SUPABASE_ANON_KEY")!;
const CORS = { "access-control-allow-origin": "*", "access-control-allow-headers": "authorization, x-client-info, apikey, content-type", "access-control-allow-methods": "POST, OPTIONS" };
const json = (o: unknown, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { ...CORS, "content-type": "application/json" } });
async function stripe(path: string, params: Record<string, string> = {}, method = "POST") {
  const r = await fetch("https://api.stripe.com/v1/" + path, { method, headers: { authorization: "Bearer " + SK, "content-type": "application/x-www-form-urlencoded" }, body: method === "GET" ? undefined : new URLSearchParams(params) });
  const j = await r.json(); if (!r.ok) throw new Error(j?.error?.message || ("Stripe " + r.status)); return j;
}
Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: CORS });
  if (!SK) return json({ error: "Stripe non configurato" }, 500);
  let b: any; try { b = await req.json(); } catch { return json({ error: "Richiesta non valida" }, 400); }
  const admin = createClient(URL_, SRK, { auth: { persistSession: false } });
  const token = String(b.token || ""); if (!token) return json({ error: "Prenotazione mancante" }, 400);
  const { data: p } = await admin.from("prenotazioni").select("id,salone_id,nome,telefono,stato,caparra_cents,caparra_stato,stripe_pi,stripe_cust,stripe_pm,data,inizio").eq("token", token).maybeSingle();
  if (!p) return json({ error: "Prenotazione non trovata" }, 404);
  const { data: s } = await admin.from("saloni").select("nome,config").eq("id", p.salone_id).maybeSingle();
  const cfg = (s?.config || {}) as any; const amount = Math.round(Number(cfg.depAmt || 10) * 100); const mode = cfg.depMode === "garanzia" ? "garanzia" : "caparra";
  const action = String(b.action || "intent");
  try {
    if (action === "intent") { // il cliente apre il pagamento
      if (p.caparra_stato === "pagata" || p.caparra_stato === "garanzia") return json({ ok: true, gia: true, modo: p.caparra_stato });
      let cust = p.stripe_cust;
      if (!cust) { const c = await stripe("customers", { name: p.nome, "metadata[telefono]": p.telefono, "metadata[salone]": p.salone_id }); cust = c.id; }
      if (mode === "caparra") {
        const pi = await stripe("payment_intents", { amount: String(amount), currency: "eur", customer: cust, "automatic_payment_methods[enabled]": "true", description: `Caparra ${s?.nome} · ${p.data} ${Math.floor(p.inizio / 60)}:${String(p.inizio % 60).padStart(2, "0")}`, "metadata[token]": token, "metadata[salone]": p.salone_id });
        await admin.from("prenotazioni").update({ stripe_pi: pi.id, stripe_cust: cust, caparra_cents: amount, caparra_stato: "da_pagare" }).eq("id", p.id);
        return json({ ok: true, modo: "caparra", client_secret: pi.client_secret, importo: amount });
      } else {
        const si = await stripe("setup_intents", { customer: cust, "automatic_payment_methods[enabled]": "true", usage: "off_session", "metadata[token]": token, "metadata[salone]": p.salone_id });
        await admin.from("prenotazioni").update({ stripe_pi: si.id, stripe_cust: cust, caparra_cents: amount, caparra_stato: "da_pagare" }).eq("id", p.id);
        return json({ ok: true, modo: "garanzia", client_secret: si.client_secret, importo: amount });
      }
    }
    if (action === "verifica") { // dopo la conferma lato client
      if (!p.stripe_pi) return json({ ok: false, stato: p.caparra_stato });
      if (p.stripe_pi.startsWith("pi_")) { const pi = await stripe("payment_intents/" + p.stripe_pi, {}, "GET"); if (pi.status === "succeeded") { await admin.from("prenotazioni").update({ caparra_stato: "pagata", stripe_pm: pi.payment_method || null }).eq("id", p.id); return json({ ok: true, stato: "pagata" }); } return json({ ok: false, stato: pi.status }); }
      const si = await stripe("setup_intents/" + p.stripe_pi, {}, "GET"); if (si.status === "succeeded") { await admin.from("prenotazioni").update({ caparra_stato: "garanzia", stripe_pm: si.payment_method }).eq("id", p.id); return json({ ok: true, stato: "garanzia" }); } return json({ ok: false, stato: si.status });
    }
    // azioni del titolare/admin: serve il JWT
    const auth = req.headers.get("authorization") || ""; const caller = createClient(URL_, ANON, { global: { headers: { authorization: auth } }, auth: { persistSession: false } });
    const { data: isAdmin } = await caller.rpc("is_admin"); const { data: ruoli } = await caller.rpc("miei_ruoli");
    const mio = isAdmin || (ruoli || []).some((r: any) => r.salone_id === p.salone_id);
    if (!mio) return json({ error: "Non autorizzato" }, 403);
    if (action === "rimborsa") {
      if (p.caparra_stato !== "pagata" || !p.stripe_pi) return json({ error: "Nessuna caparra da rimborsare" }, 400);
      await stripe("refunds", { payment_intent: p.stripe_pi });
      await admin.from("prenotazioni").update({ caparra_stato: "rimborsata" }).eq("id", p.id); return json({ ok: true, stato: "rimborsata" });
    }
    if (action === "addebita") {
      if (p.caparra_stato !== "garanzia" || !p.stripe_pm || !p.stripe_cust) return json({ error: "Nessuna carta a garanzia" }, 400);
      const pi = await stripe("payment_intents", { amount: String(p.caparra_cents || amount), currency: "eur", customer: p.stripe_cust, payment_method: p.stripe_pm, off_session: "true", confirm: "true", description: `Mancata presentazione ${s?.nome} · ${p.data}`, "metadata[token]": token });
      if (pi.status !== "succeeded") return json({ error: "Addebito non riuscito: " + pi.status }, 402);
      await admin.from("prenotazioni").update({ caparra_stato: "addebitata", stripe_pi: pi.id }).eq("id", p.id); return json({ ok: true, stato: "addebitata" });
    }
    return json({ error: "Azione sconosciuta" }, 400);
  } catch (e: any) { return json({ error: e.message }, 400); }
});
