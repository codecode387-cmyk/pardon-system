// api/bg.js - stores the chosen display background for a room, separately from the verse,
// so it always reaches the room screen. Uses the same Upstash store as the relay.
module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  const url = process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN;
  if (!url || !token) return res.status(501).json({ error: "Upstash is not connected in Vercel" });

  const room = String((req.query && req.query.room) || "").toLowerCase();
  if (!/^[a-z0-9]{8,40}$/.test(room)) return res.status(400).json({ error: "bad room code" });
  const key = "vs:bg:" + room;
  const auth = { headers: { Authorization: "Bearer " + token } };

  try {
    if (req.method === "POST") {
      let b = req.body;
      if (typeof b === "string") { try { b = JSON.parse(b); } catch (e) { b = {}; } }
      const bg = String((b && b.bg) || "");
      if (!/^(?:[a-z]{2,12}|custom:#[0-9a-fA-F]{6})$/.test(bg)) return res.status(400).json({ error: "bad background value" });
      const r = await fetch(url + "/set/" + encodeURIComponent(key) + "/" + encodeURIComponent(bg) + "/EX/604800", auth);
      if (!r.ok) return res.status(502).json({ error: "Upstash said " + r.status });
      return res.status(200).json({ ok: true, bg });
    }
    const r = await fetch(url + "/get/" + encodeURIComponent(key), auth);
    const d = await r.json().catch(() => null);
    return res.status(200).json({ bg: (d && d.result) || null });
  } catch (e) {
    return res.status(500).json({ error: String((e && e.message) || e) });
  }
};
