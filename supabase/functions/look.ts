// Oramia · Edge Function "look": prova un taglio o un colore su un selfie (Google Gemini, immagine → immagine)
const KEY = Deno.env.get("GEMINI_API_KEY") || Deno.env.get("API GOOGLE") || Deno.env.get("api google") || "";
const MODELS = ["gemini-2.5-flash-image", "gemini-3-pro-image-preview", "gemini-2.0-flash-preview-image-generation"];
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
  const q = await fetch(`${SB}/rest/v1/saloni?id=eq.${encodeURIComponent(salone)}&select=addon_look,stato,prova_fino,pagato_fino`, { headers: { apikey: AK, authorization: `Bearer ${AK}` } });
  const rows: any[] = q.ok ? await q.json() : [];
  const s0 = rows[0]; const oggi = new Date().toISOString().slice(0, 10);
  const attivo = s0 && ((s0.stato === "attivo" && (!s0.pagato_fino || s0.pagato_fino >= oggi)) || (s0.stato === "prova" && s0.prova_fino >= oggi));
  if (!s0 || !s0.addon_look || !attivo) return json({ error: "Servizio non attivo per questo salone" }, 403);
  const what = kind === "barba" ? "beard and hair" : kind === "estetica" ? "eyebrows, lashes, makeup or skin finish" : "hair";
  const where = kind === "barba" ? "barber" : kind === "estetica" ? "beauty salon" : "hair salon";
  const prompt = `Photo editing task. Keep this exact person: same face, identity, expression, pose, lighting, background and clothing. Change ONLY the ${what} to: ${style}. Make it look like a real photo taken after a visit to a professional ${where}: natural, realistic, flattering, no text, no watermark. Output the edited photo.`;
  const errors: string[] = [];
  for (const m of MODELS) {
    try { const out = await gen(m, prompt, mime, image); return json(out); } catch (e: any) { errors.push(e.message); }
  }
  return json({ error: "Generazione non riuscita", detail: errors }, 502);
});
