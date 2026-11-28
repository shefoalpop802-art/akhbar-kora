// Vercel serverless function: server-side proxy + cache for the Ajel Wire API.
// The API key lives only in the AJEL_API_KEY environment variable, never in the client.
// Caches at the edge for 5 minutes (s-maxage=300) with stale-while-revalidate,
// so upstream calls stay ~12/hour regardless of visitor count once served from edge cache.

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 's-maxage=300, stale-while-revalidate=600');
  res.setHeader('Access-Control-Allow-Origin', '*');

  var key = process.env.AJEL_API_KEY;
  if (!key) {
    res.status(503).json({ items: [], error: 'news not configured' });
    return;
  }

  try {
    var r = await fetch('https://ajel.sa/api/wire/v1/latest?language=ar&section=sports&limit=20', {
      headers: { 'x-api-key': key, 'accept': 'application/json' }
    });
    if (!r.ok) throw new Error('upstream ' + r.status);
    var data = await r.json();
    var items = (data.data || [])
      .filter(function (a) { return !a.usage || a.usage.republication_allowed !== false; })
      .map(function (a) {
        return {
          title: a.title,
          link: a.canonical_url || (a.attribution && a.attribution.url) || '',
          desc: a.summary || '',
          ts: a.published_at,
          source: (a.attribution && a.attribution.text) || 'المصدر: صحيفة عاجل'
        };
      });
    res.status(200).json({ items: items, checkedAt: new Date().toISOString() });
  } catch (e) {
    res.status(502).json({ items: [], error: 'upstream unavailable' });
  }
};
