// Oramia · Edge Function "wa": invia i messaggi WhatsApp in coda e genera i promemoria del giorno prima.
// Chiamata ogni 5 minuti da pg_cron (vedi schema v9). Secrets: WA_TOKEN, WA_PHONE_ID, (opz.) WA_TEMPLATE_* ; SUPABASE_SERVICE_ROLE_KEY è automatico.
const TOKEN = Deno.env.get("WA_TOKEN") || "";
const PHONE_ID = Deno.env.get("WA_PHONE_ID") || "";
const SB = Deno.env.get("SUPABASE_URL") || "", SRK = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
const H = { apikey: SRK, authorization: `Bearer ${SRK}`, "content-type": "application/json" };
const DAYS = ["domenica","lunedì","martedì","mercoledì","giovedì","venerdì","sabato"], MONTHS = ["gen","feb","mar","apr","mag","giu","lug","ago","set","ott","nov","dic"];
const hm = (m: number) => `${Math.floor(m / 60)}:${String(m % 60).padStart(2, "0")}`;
const e164 = (t: string) => { let d = String(t).replace(/\D/g, ""); if (d.startsWith("00")) d = d.slice(2); if (d.length === 10 && d.startsWith("3")) d = "39" + d; return d; };

async function sendText(to: string, body: string) {
  const r = await fetch(`https://graph.facebook.com/v21.0/${PHONE_ID}/messages`, {
    method: "POST", headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
    body: JSON.stringify({ messaging_product: "whatsapp", to: e164(to), type: "text", text: { body, preview_url: false } }),
  });
  const j: any = await r.json();
  if (!r.ok) throw new Error(j?.error?.message || `HTTP ${r.status}`);
  return j?.messages?.[0]?.id || "ok";
}

async function creaPromemoria() {
  // prenotazioni di domani, saloni con piano pro/look attivi, senza già un promemoria
  const d = new Date(); d.setDate(d.getDate() + 1); const domani = d.toISOString().slice(0, 10);
  const q = await fetch(`${SB}/rest/v1/prenotazioni?data=eq.${domani}&stato=eq.ok&select=id,salone_id,nome,telefono,inizio,servizi,token,saloni!inner(nome,piano,stato,config)`, { headers: H });
  const rows: any[] = q.ok ? await q.json() : [];
  let n = 0;
  for (const b of rows) {
    const s = b.saloni; if (!s || s.piano === "start" || s.stato === "sospeso") continue;
    const dup = await fetch(`${SB}/rest/v1/messaggi?select=id&tipo=eq.promemoria&telefono=eq.${encodeURIComponent(b.telefono)}&salone_id=eq.${b.salone_id}&creato_il=gte.${new Date(Date.now() - 36e5 * 36).toISOString()}`, { headers: H }).then(r => r.json()).catch(() => []);
    if (Array.isArray(dup) && dup.length) continue;
    const servizi = (s.config?.services || []).filter((x: any) => (b.servizi || []).includes(x.id)).map((x: any) => x.name).join(" + ") || "il tuo appuntamento";
    const testo = `Promemoria: domani alle ${hm(b.inizio)} hai ${servizi} da ${s.nome}. Per spostare o disdire: www.oramia.it/p/${b.token}`;
    await fetch(`${SB}/rest/v1/messaggi`, { method: "POST", headers: H, body: JSON.stringify({ salone_id: b.salone_id, telefono: b.telefono, nome: b.nome, testo, tipo: "promemoria" }) });
    n++;
  }
  return n;
}

Deno.serve(async (req: Request) => {
  if (!SRK) return new Response("service key mancante", { status: 500 });
  const promemoria = await creaPromemoria().catch(e => "errore: " + e.message);
  if (!TOKEN || !PHONE_ID) return Response.json({ promemoria, invio: "WhatsApp non configurato (WA_TOKEN / WA_PHONE_ID)" });
  // coda: messaggi non ancora inviati, saloni non start
  const q = await fetch(`${SB}/rest/v1/messaggi?inviato_il=is.null&select=id,salone_id,telefono,testo,tipo,saloni!inner(piano,stato)&order=creato_il.asc&limit=50`, { headers: H });
  const rows: any[] = q.ok ? await q.json() : [];
  const out: any[] = [];
  for (const m of rows) {
    if (m.saloni?.piano === "start" || m.saloni?.stato === "sospeso") { await fetch(`${SB}/rest/v1/messaggi?id=eq.${m.id}`, { method: "PATCH", headers: H, body: JSON.stringify({ inviato_il: new Date().toISOString(), esito: "saltato: piano" }) }); continue; }
    try {
      const id = await sendText(m.telefono, m.testo);
      await fetch(`${SB}/rest/v1/messaggi?id=eq.${m.id}`, { method: "PATCH", headers: H, body: JSON.stringify({ inviato_il: new Date().toISOString(), esito: "ok " + id }) });
      out.push({ id: m.id, ok: true });
    } catch (e: any) {
      await fetch(`${SB}/rest/v1/messaggi?id=eq.${m.id}`, { method: "PATCH", headers: H, body: JSON.stringify({ tentativi: (m.tentativi || 0) + 1, esito: "errore: " + e.message.slice(0, 200) }) });
      out.push({ id: m.id, ok: false, error: e.message });
    }
  }
  return Response.json({ promemoria, inviati: out });
});
