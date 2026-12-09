// GET /api/search?q=where jesus died&t=bible:ID&abbr=TPT&name=The Passion Translation
//   ->  { refs: ["John 19:30", ...], via: ["ai", "bible"], hint: "" }
//
// ANTHROPIC_API_KEY  understands descriptions ("where Jesus died")  (best, works for every translation)
// BIBLE_API_KEY      exact-word search through API.Bible (falls back to KJV/NIV/WEB when the selected translation can't be searched)
// BIBLE_API_KEY_2    optional SECOND API.Bible key (for Bibles the first key does not have, e.g. NLT). Both keys are searched.
// ANTHROPIC_MODEL    optional. If it is wrong, the server retries with a built-in model.
// SEARCH_BIBLE_ID    optional: an extra API.Bible Bible id to search in
// OPERATOR_PIN       same PIN as /api/dg-token.

const MODELS = [process.env.ANTHROPIC_MODEL, "claude-haiku-5-5", "claude-sonnet-5-5"]
  .filter(Boolean).filter((m, i, a) => a.indexOf(m) === i);

const withTimeout = (p, ms) => {
  let timer;
  return Promise.race([p, new Promise((_, rej) => { timer = setTimeout(() => rej(new Error("timed out")), ms); })])
    .finally(() => clearTimeout(timer));
};

const SYSTEM =
  "You help a church operator find Bible passages quickly. The operator gives words from a verse, or describes a story, person, place or topic, " +
  "or asks where something happened or is written ('where Jesus died', 'where Solomon died', 'the verse about not worrying'). " +
  "Reply with JSON only, no other text: {\"refs\":[\"John 19:30\"]}. " +
  "Give up to 6 references, best match first. Use ONE verse per reference, never ranges: 'Book chapter:verse'. " +
  "Use standard English book names (1 Corinthians, Psalms, Song of Solomon). " +
  "The reference is the same in every Bible translation, so ignore translation wording and go by meaning. " +
  "Only give verses you are sure exist. If nothing fits, reply {\"refs\":[]}.";

function parseRefs(text) {
  const clean = String(text).replace(/```json|```/g, "");
  const m = /\{[\s\S]*\}/.exec(clean);
  if (m) { try { const r = JSON.parse(m[0]).refs; if (Array.isArray(r)) return r.map(String); } catch (_) {} }
  // fallback: pull anything that looks like "Book 3:16" out of the text
  return clean.match(/(?:[123]\s)?[A-Z][a-z]+(?:\s(?:of\s)?[A-Z][a-z]+)?\s\d+:\d+/g) || [];
}

async function askModel(model, q) {
  const r = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "x-api-key": process.env.ANTHROPIC_API_KEY, "anthropic-version": "2023-06-01", "content-type": "application/json" },
    body: JSON.stringify({ model, max_tokens: 300, system: SYSTEM, messages: [{ role: "user", content: q }] }),
  });
  if (!r.ok) {
    const body = await r.text().catch(() => "");
    const e = new Error(`Claude (${model}) answered ${r.status}: ${body.slice(0, 160)}`);
    e.status = r.status;
    throw e;
  }
  const d = await r.json();
  return parseRefs((d.content || []).map((b) => b.text || "").join("")).slice(0, 6);
}

async function viaAI(q) {
  let lastErr;
  for (const model of MODELS.slice(0, 2)) {              // a bad model name or overload: try the next one
    try { return await askModel(model, q); }
    catch (e) { lastErr = e; if (e.status === 401 || e.status === 403) break; }   // bad key: retrying will not help
  }
  throw lastErr;
}

// The API.Bible keys that are set (the first one, then the optional second one).
const key1 = () => process.env.BIBLE_API_KEY || "";
const key2 = () => process.env.BIBLE_API_KEY_2 || "";
const anyBibleKey = () => !!(key1() || key2());

// English Bibles each API.Bible key can use (kept for an hour, per key).
const bibleCache = new Map();
async function listBibles(key) {
  const c = bibleCache.get(key);
  if (c && c.list.length && Date.now() - c.at < 3600e3) return c.list;
  const r = await fetch("https://rest.api.bible/v1/bibles?language=eng", { headers: { "api-key": key } });
  if (!r.ok) throw new Error("API.Bible answered " + r.status + " when listing Bibles");
  const list = ((await r.json()).data || []).filter((b) => b && b.id);
  bibleCache.set(key, { at: Date.now(), list });
  return list;
}
const abbrOf = (b) => String(b.abbreviationLocal || b.abbreviation || "").toUpperCase();

// Which API.Bible Bibles to search, best first, each with the key that can open it:
// the selected one, one with the same abbreviation (from either key), then fallbacks.
async function chooseBibleIds(t, abbr) {
  const picks = [];                                        // [{ id, key }]
  const add = (id, key) => { if (id && key && !picks.some((p) => p.id === id)) picks.push({ id, key }); };
  if (t.startsWith("bible:") && key1()) add(t.slice(6), key1());
  if (t.startsWith("bible2:") && key2()) add(t.slice(7), key2());

  const lists = [];                                        // [{ key, list }]
  let lastErr = null;
  for (const key of [key1(), key2()].filter(Boolean)) {
    try { lists.push({ key, list: await listBibles(key) }); } catch (e) { lastErr = e; }
  }
  if (!lists.length && !picks.length && !process.env.SEARCH_BIBLE_ID) throw lastErr || new Error("No API.Bible key is set.");

  const want = String(abbr || "").toUpperCase();
  if (want) for (const { key, list } of lists) for (const b of list) if (abbrOf(b) === want) add(b.id, key);
  add(process.env.SEARCH_BIBLE_ID, key1() || key2());
  for (const p of ["KJV", "NIV", "WEB", "ASV", "NKJV"]) {
    for (const { key, list } of lists) { const b = list.find((x) => abbrOf(x) === p); if (b) add(b.id, key); }
  }
  if (!picks.length) for (const { key, list } of lists) if (list[0]) { add(list[0].id, key); break; }
  if (!picks.length) throw new Error("Your API.Bible key has no English Bibles enabled. Enable some in the API.Bible dashboard.");
  return picks;
}

async function viaBible(q, bibleId, key) {
  const url = `https://rest.api.bible/v1/bibles/${encodeURIComponent(bibleId)}/search?query=${encodeURIComponent(q)}&limit=6&sort=relevance`;
  const r = await fetch(url, { headers: { "api-key": key } });
  if (!r.ok) throw new Error("API.Bible answered " + r.status);
  const d = await r.json();
  const verses = (d.data && d.data.verses) || [];
  const passages = (d.data && d.data.passages) || [];
  return [...verses, ...passages].map((v) => v.reference).filter(Boolean).slice(0, 6);
}

module.exports = async (req, res) => {
  res.setHeader("Cache-Control", "no-store");

  const pin = process.env.OPERATOR_PIN;
  if (pin && req.headers["x-pin"] !== pin) return res.status(401).json({ error: "Wrong or missing PIN" });

  const q = String(req.query.q || "").trim().slice(0, 300);
  if (q.length < 3) return res.status(400).json({ error: "Type a few more words" });
  const t = String(req.query.t || "");
  const abbr = String(req.query.abbr || "").slice(0, 20);
  const hasAI = !!process.env.ANTHROPIC_API_KEY, hasBible = anyBibleKey();

  if (!hasAI && !hasBible) {
    return res.status(501).json({ error: "Search is not set up on the server. Add ANTHROPIC_API_KEY (best) or BIBLE_API_KEY in Vercel and redeploy." });
  }

  const errors = [];
  const jobs = [];
  if (hasAI) jobs.push(withTimeout(viaAI(q), 9000).then((refs) => ({ tag: "ai", refs })).catch((e) => { errors.push("AI: " + e.message); return { tag: "ai", refs: [] }; }));
  if (hasBible) {
    jobs.push(withTimeout((async () => {
      const picks = await chooseBibleIds(t, abbr);
      const out = [];
      for (const { id, key } of picks.slice(0, hasAI ? 1 : 3)) {
        if (out.length >= 6) break;
        try { out.push(...await viaBible(q, id, key)); } catch (e) { errors.push("Bible: " + e.message); }
      }
      return out;
    })(), 8500).then((refs) => ({ tag: "bible", refs })).catch((e) => { errors.push("Bible: " + e.message); return { tag: "bible", refs: [] }; }));
  }
  const settled = await Promise.all(jobs);
  const got = {};
  for (const s of settled) got[s.tag] = s.refs;

  const refs = [], via = [];
  const add = (arr, tag) => {
    let any = false;
    for (const r of arr || []) {
      const ref = String(r).trim();
      if (ref && !refs.some((x) => x.toLowerCase() === ref.toLowerCase())) { refs.push(ref); any = true; }
    }
    if (any && !via.includes(tag)) via.push(tag);
  };
  add(got.ai, "ai");
  add((got.bible || []).slice(0, got.ai && got.ai.length ? 3 : 6), "bible");

  if (!refs.length && errors.length) return res.status(502).json({ error: errors.join(" | ").slice(0, 400) });
  return res.status(200).json({ refs: refs.slice(0, 8), via, hint: errors.length ? errors[0] : "" });
};
