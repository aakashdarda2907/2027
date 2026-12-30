const crypto = require('crypto');

const hash = (s) => crypto.createHash('sha256').update(s).digest('hex');

// POST {code, rev}        -> quick check: {rev, same:true} if nothing changed, else {rev, data}
// POST {code, rev, data}  -> merge this device's changes (newest wins per item)
module.exports = async (req, res) => {
  const url = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
  if (!url || !token) return res.status(503).json({ error: 'Database not connected' });
  if (req.method !== 'POST') return res.status(405).end();

  const { code, data, rev } = req.body || {};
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

  try {
    if (!data) {
      const current = await redis(['GET', key + ':rev']);
      if (current && current === rev) return res.status(200).json({ rev: current, same: true });
      const raw = (await redis(['GET', key])) || '{}';
      if (!current) await redis(['SET', key + ':rev', hash(raw)]);
      return res.status(200).json({ rev: hash(raw), data: JSON.parse(raw) });
    }
    const raw = (await redis(['GET', key])) || '{}';
    const merged = JSON.parse(raw);
    let changed = false;
    for (const k in data) {
      if (!merged[k] || data[k].t > merged[k].t) { merged[k] = data[k]; changed = true; }
    }
    const out = changed ? JSON.stringify(merged) : raw;
    if (changed) await redis(['MSET', key, out, key + ':rev', hash(out)]);
    res.status(200).json({ rev: hash(out), data: merged });
  } catch (e) {
    res.status(500).json({ error: 'Sync failed' });
  }
};
