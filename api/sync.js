const crypto = require('crypto');
const zlib = require('zlib');

// Stored compressed to stay well inside the free bandwidth. Older plain JSON is still read.
const pack = (s) => 'gz:' + zlib.gzipSync(s).toString('base64');
const unpack = (s) => (!s ? '{}' : s.startsWith('gz:') ? zlib.gunzipSync(Buffer.from(s.slice(3), 'base64')).toString() : s);

const hash = (s) => crypto.createHash('sha256').update(s).digest('hex');

// POST {code, rev}        -> quick check: {rev, same:true} if nothing changed, else {rev, data}
// POST {code, rev, data}  -> merge this device's changes (newest wins per item)
module.exports = async (req, res) => {
  const url = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
  if (!url || !token) return res.status(503).json({ error: 'Database not connected' });
  if (req.method !== 'POST') return res.status(405).end();

  const { code, data, rev, check, device, remove, board, getBoard } = req.body || {};
  if (typeof code !== 'string' || code.length < 12 || (data !== undefined && (!data || typeof data !== 'object'))) {
    return res.status(400).json({ error: 'Bad request' });
  }

  const key = 'myday:' + hash(code);
  const redis = async (command) => {
    const r = await fetch(url, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      body: JSON.stringify(command),
    });
    if (!r.ok) throw new Error('Database error');
    return (await r.json()).result;
  };

  // Who is linked: written only about once a minute per device, to stay well inside the free plan.
  const devices = async () => {
    if (device && typeof device.id === 'string') {
      await redis(['HSET', key + ':dev', device.id.slice(0, 40), JSON.stringify({ name: String(device.name).slice(0, 40), seen: Date.now() })]);
    }
    if (typeof remove === 'string') await redis(['HDEL', key + ':dev', remove]);
    if (!device && !remove) return {};
    const flat = (await redis(['HGETALL', key + ':dev'])) || [];
    const list = [];
    for (let i = 0; i < flat.length; i += 2) list.push({ id: flat[i], ...JSON.parse(flat[i + 1]) });
    return { devices: list, now: Date.now() };
  };

  try {
    // The vision poster is kept apart from everyday data, so it is only transferred when it changes.
    if (getBoard) {
      const saved = await redis(['GET', key + ':board']);
      return res.status(200).json({ board: saved ? JSON.parse(saved) : null });
    }
    if (board) {
      if (typeof board.id !== 'string' || typeof board.img !== 'string' || board.img.length > 900000) return res.status(400).json({ error: 'Picture too large' });
      await redis(['SET', key + ':board', JSON.stringify({ id: board.id, img: board.img })]);
      return res.status(200).json({ ok: true });
    }
    if (check) return res.status(200).json({ found: (await redis(['EXISTS', key])) === 1 });
    const extra = await devices();
    if (!data) {
      const current = await redis(['GET', key + ':rev']);
      if (current && current === rev) return res.status(200).json({ rev: current, same: true, ...extra });
      const raw = unpack(await redis(['GET', key]));
      if (!current) await redis(['SET', key + ':rev', hash(raw)]);
      return res.status(200).json({ rev: hash(raw), data: JSON.parse(raw), ...extra });
    }
    const raw = unpack(await redis(['GET', key]));
    const merged = JSON.parse(raw);
    let changed = false;
    for (const k in data) {
      if (!merged[k] || data[k].t > merged[k].t) { merged[k] = data[k]; changed = true; }
    }
    const out = changed ? JSON.stringify(merged) : raw;
    // A brand-new code is saved even when empty, so another device can find it.
    if (changed || Object.keys(merged).length === 0) await redis(['MSET', key, pack(out), key + ':rev', hash(out)]);
    // If this device was already up to date, there is nothing to send back.
    res.status(200).json(rev === hash(raw) ? { rev: hash(out), ...extra } : { rev: hash(out), data: merged, ...extra });
  } catch (e) {
    res.status(500).json({ error: 'Sync failed' });
  }
};
