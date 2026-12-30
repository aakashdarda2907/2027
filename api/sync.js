const crypto = require('crypto');

module.exports = async (req, res) => {
  const url = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
  if (!url || !token) return res.status(503).json({ error: 'Database not connected' });
  if (req.method !== 'POST') return res.status(405).end();

  const { code, data } = req.body || {};
  if (typeof code !== 'string' || code.length < 12 || !data || typeof data !== 'object') {
    return res.status(400).json({ error: 'Bad request' });
  }

  const key = 'myday:' + crypto.createHash('sha256').update(code).digest('hex');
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
    const merged = JSON.parse((await redis(['GET', key])) || '{}');
    for (const k in data) {
      if (!merged[k] || data[k].t > merged[k].t) merged[k] = data[k];
    }
    await redis(['SET', key, JSON.stringify(merged)]);
    res.status(200).json({ data: merged });
  } catch (e) {
    res.status(500).json({ error: 'Sync failed' });
  }
};
