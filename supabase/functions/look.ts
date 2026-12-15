// Oramia · Edge Function "look": prova un taglio o un colore su un selfie (Google Gemini, immagine → immagine)
const KEY = Deno.env.get("GEMINI_API_KEY") || Deno.env.get("API GOOGLE") || Deno.env.get("api google") || "";
const MODELS = ["gemini-3.1-flash-image", "gemini-2.5-flash-image", "gemini-3-pro-image-preview"];
const CLASSIFIERS = ["gemini-3.5-flash-lite", "gemini-3-flash", "gemini-2.5-flash"];
const CORS = { "access-control-allow-origin": "*", "access-control-allow-headers": "authorization, x-client-info, apikey, content-type", "access-control-allow-methods": "POST, OPTIONS" };
const json = (o: unknown, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { ...CORS, "content-type": "application/json" } });

async function gen(model: string, prompt: string, mime: string, data: string) {
  const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${KEY}`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ contents: [{ parts: [{ text: prompt }, { inline_data: { mime_type: mime, data } }] }], generationConfig: { responseModalities: ["IMAGE", "TEXT"] } }),
    signal: AbortSignal.timeout(50000),
  });
  const j: any = await r.json();
  if (!r.ok) throw new Error(`${model}: ${j?.error?.message || r.status}`);
  const parts = j?.candidates?.[0]?.content?.parts || [];
  const img = parts.find((p: any) => p.inlineData || p.inline_data);
  if (!img) throw new Error(`${model}: nessuna immagine (${(parts.find((p: any) => p.text)?.text || "").slice(0, 120)})`);
  const d = img.inlineData || img.inline_data;
  return { mime: d.mimeType || d.mime_type || "image/png", data: d.data, model };
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: CORS });
  if (!KEY) return json({ error: "Chiave Google mancante" }, 500);
  let body: any; try { body = await req.json(); } catch { return json({ error: "Richiesta non valida" }, 400); }
  const { image, mime = "image/jpeg", style, kind = "capelli" } = body || {};
  if (!image || !style) return json({ error: "Servono foto e stile" }, 400);
  if (String(image).length > 6_000_000) return json({ error: "Foto troppo grande" }, 413);
  // il servizio è un extra: solo saloni con addon_look attivo e licenza valida
  const salone = String(body.salone || "");
  const SB = Deno.env.get("SUPABASE_URL") || "", AK = Deno.env.get("SUPABASE_ANON_KEY") || "";
  const q = await fetch(`${SB}/rest/v1/saloni?id=eq.${encodeURIComponent(salone)}&select=addon_look,piano,stato,prova_fino,pagato_fino`, { headers: { apikey: AK, authorization: `Bearer ${AK}` } });
  const rows: any[] = q.ok ? await q.json() : [];
  const s0 = rows[0]; const oggi = new Date().toISOString().slice(0, 10);
  const attivo = s0 && ((s0.stato === "attivo" && (!s0.pagato_fino || s0.pagato_fino >= oggi)) || (s0.stato === "prova" && s0.prova_fino >= oggi));
  const haLook = s0 && (s0.addon_look || s0.piano === "look" || s0.stato === "prova");
  if (!s0 || !haLook || !attivo) return json({ error: "Servizio non attivo per questo salone" }, 403);
  // ---- controllo soggetto e richiesta: solo capelli, barba, unghie ----
  const note = String(body.note || "").slice(0, 200);
  const listino: { id: string; nome: string; prezzo?: number }[] = Array.isArray(body.servizi) ? body.servizi.slice(0, 60).map((x: any) => ({ id: String(x.id), nome: String(x.nome || ""), prezzo: Number(x.prezzo) || 0 })) : [];
  const kinds: Record<string, { soggetto: string; cosa: string; dove: string }> = {
    capelli: { soggetto: "viso", cosa: "hair (cut, color, styling)", dove: "hair salon" },
    barba: { soggetto: "viso", cosa: "hair and beard (cut, fade, beard shape)", dove: "barber shop" },
    mani: { soggetto: "mani", cosa: "fingernails (manicure: shape, length, color, nail art)", dove: "nail salon" },
    piedi: { soggetto: "piedi", cosa: "toenails (pedicure: shape, color, nail art)", dove: "nail salon" },
  };
  let classif: any = null;
  let kd = kinds[kind] || null; // kind "auto": lo decide il classificatore dalla foto e dalla richiesta
  try {
    const chkBody = JSON.stringify({ contents: [{ parts: [{ text: `You screen photos and requests for a hair, barber & nail salon "try the look" tool. Answer ONLY JSON: {"soggetto":"viso|mani|piedi|altro","ambito":"capelli|barba|mani|piedi|altro","richiesta_ok":true|false,"motivo":"breve, in italiano","servizi":["id",...]}.
soggetto = what the photo shows: "viso" = ONE adult person whose head and hair are clearly visible (selfie, portrait, half-body or full-body photo are all fine if the head is clearly visible); "mani" = mainly hands/fingernails; "piedi" = mainly feet/toenails; "altro" = no person's head visible, a crowd, a child, a drawing/logo, an object or a landscape.
ambito = what the request is about: "capelli" (haircut, hair color, styling, fade, fringe...), "barba" (beard, mustache, shave; if it mentions both hair and beard answer "barba"), "mani" (manicure, fingernails), "piedi" (pedicure, toenails), "altro" (anything else).
richiesta_ok = true if the request concerns hair, beard or nails and matches the photo (hair/beard needs soggetto viso, nails need mani or piedi). false if it asks for clothes/outfit, body shape, face/eye changes, tattoos, other people, background, or is unrelated or empty.
servizi = the ids of the salon services needed to realize the request, chosen ONLY from this price list (prefer a single combined service when it covers everything, e.g. "Taglio + barba" instead of two; include a color service only if the request asks for color; include every paid service the request implies; empty list if none fits): ${JSON.stringify(listino)}.\nRequest (Italian, from the client): "${(style + " " + note).replace(/"/g, "'")}".` }, { inline_data: { mime_type: mime, data: image } }] }], generationConfig: { responseMimeType: "application/json", temperature: 0 } });
    let cj: any = null;
    for (const cm of CLASSIFIERS) {
      const chk = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${cm}:generateContent?key=${KEY}`, { method: "POST", headers: { "content-type": "application/json" }, body: chkBody });
      const cjx = await chk.json();
      if (chk.ok && cjx?.candidates?.length) { cj = cjx; break; }
      console.log("classificatore", cm, chk.status, JSON.stringify(cjx).slice(0, 200));
    }
    if (!cj) throw new Error("classificatore");
    const txt = cj.candidates[0]?.content?.parts?.map((p: any) => p.text || "").join("") || "{}";
    const c = JSON.parse(txt.replace(/^```json|```$/g, ""));
    console.log("classificazione", kind, JSON.stringify(c));
    classif = c;
    if (!kd) kd = kinds[c.ambito] || null;
    if (c.richiesta_ok === false || !kd || c.ambito === "altro") return json({ error: "Prova il look è dedicato a tagli, colore, barba e unghie: descrivi cosa vuoi cambiare a capelli, barba o unghie." + (c.motivo ? " (" + c.motivo + ")" : ""), classificazione: c }, 422);
    if (c.soggetto !== kd.soggetto) return json({ error: (kd.soggetto === "viso" ? "Serve una foto in cui si vedano bene testa e capelli di una sola persona." : kd.soggetto === "mani" ? "Serve una foto delle mani con le unghie ben visibili." : "Serve una foto dei piedi con le unghie ben visibili.") + (c.motivo ? " (" + c.motivo + ")" : ""), classificazione: c }, 422);
  } catch (_) { if (!kd) kd = kinds.capelli; /* classificatore non disponibile: si prosegue con le regole del prompt */ }
  const keep = kd.soggetto === "viso" ? "same face, identity, expression, pose, lighting, background and clothing" : "same hands/feet, skin, pose, lighting, background, jewelry and clothing";
  const prompt = `Photo editing task for a ${kd.dove}. Keep this exact photo: ${keep}. Change ONLY the ${kd.cosa} according to this request written in Italian by the client: "${style}"${note ? " (" + note + ")" : ""}. Do NOT change clothes, body, face features, skin or anything else. Make it look like a real photo taken after a visit to a professional ${kd.dove}: natural, realistic, flattering, no text, no watermark. Output the edited photo.`;
  const errors: string[] = [];
  for (const m of MODELS) {
    try { const out = await gen(m, prompt, mime, image); return json({ ...out, ambito: Object.keys(kinds).find((x) => kinds[x] === kd) || "", servizi: Array.isArray(classif?.servizi) ? classif.servizi.filter((id: any) => listino.some((l) => l.id === String(id))).map(String) : [] }); } catch (e: any) { errors.push(e.message); }
  }
  return json({ error: "Generazione non riuscita", detail: errors }, 502);
});
