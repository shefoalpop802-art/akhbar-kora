// Vercel serverless proxy for TheSportsDB free API.
// The browser page calls /api/matches?path=<tsdb-path>; we fetch server-side
// and cache at the Vercel edge so the shared public key isn't hammered per-visitor.
module.exports = async function handler(req, res) {
  try {
    var raw = (req.url.split('?')[1] || '').split('&').map(function(p){ return p.split('='); });
    var pathParam = '';
    for (var i = 0; i < raw.length; i++) {
      if (raw[i][0] === 'path') { pathParam = decodeURIComponent(raw[i].slice(1).join('=')); break; }
    }
    if (!pathParam || !/^[a-z0-9_\-.?&=]+$/i.test(pathParam)) {
      res.status(400).json({ error: 'bad path' });
      return;
    }
    var upstream = 'https://www.thesportsdb.com/api/v1/json/123/' + pathParam;
    var r = await fetch(upstream, { headers: { 'User-Agent': 'akhbar-kora/1.0' } });
    var text = await r.text();
    res.setHeader('Cache-Control', 's-maxage=120, stale-while-revalidate=300');
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.status(r.status).send(text);
  } catch (e) {
    res.status(502).json({ error: 'upstream failed' });
  }
};
