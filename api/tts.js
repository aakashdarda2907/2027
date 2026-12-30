const crypto = require('crypto');

// Optional natural voice using Azure AI Speech (free F0 tier). Off until the two AZURE_ variables are set.
const VOICES = ['en-IN-NeerjaNeural', 'en-IN-PrabhatNeural', 'en-US-AvaMultilingualNeural', 'en-US-AndrewMultilingualNeural', 'en-GB-SoniaNeural'];
const xml = (s) => s.replace(/[<>&'"]/g, (c) => `&#${c.charCodeAt(0)};`);

module.exports = async (req, res) => {
  const { AZURE_SPEECH_KEY: key, AZURE_SPEECH_REGION: region } = process.env;
  if (req.method === 'GET') return res.status(200).json({ on: Boolean(key && region) });
  if (req.method !== 'POST') return res.status(405).end();
  if (!key || !region) return res.status(503).json({ error: 'Voice not set up' });

  const { code, text, voice } = req.body || {};
  if (typeof code !== 'string' || typeof text !== 'string' || !text || text.length > 1500 || !VOICES.includes(voice)) {
    return res.status(400).json({ error: 'Bad request' });
  }
  try {
    // Only people with a sync code that exists may use the monthly voice allowance.
    const db = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
    const token = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
    const found = await fetch(db, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      body: JSON.stringify(['EXISTS', 'myday:' + crypto.createHash('sha256').update(code).digest('hex')]),
    }).then((r) => r.json());
    if (found.result !== 1) return res.status(403).json({ error: 'Turn on syncing first' });

    const r = await fetch(`https://${region}.tts.speech.microsoft.com/cognitiveservices/v1`, {
      method: 'POST',
      headers: {
        'Ocp-Apim-Subscription-Key': key,
        'Content-Type': 'application/ssml+xml',
        'X-Microsoft-OutputFormat': 'audio-24khz-48kbitrate-mono-mp3',
        'User-Agent': 'myday',
      },
      body: `<speak version="1.0" xml:lang="en-US"><voice name="${voice}">${xml(text)}</voice></speak>`,
    });
    if (!r.ok) return res.status(502).json({ error: 'Voice service refused (' + r.status + ')' });
    res.setHeader('Content-Type', 'audio/mpeg');
    res.status(200).send(Buffer.from(await r.arrayBuffer()));
  } catch (e) {
    res.status(500).json({ error: 'Voice failed' });
  }
};
