// Vercel serverless function: server-side proxy + cache for the Ajel Wire API.
// The API key lives only in the AJEL_API_KEY environment variable, never in the client.
// Caches at the edge for 5 minutes (s-maxage=300) with stale-while-revalidate.
// Football relevance (verified 28 Nov 2026 against the live API):
// - /v1/latest?section=sports carries ALL sports and items have no topic tags.
// - /v1/topics/{slug}/articles gives curated football feeds (federations + some clubs).
// So the grid = football topic feeds + sports items that pass a football-lexicon filter.
// Conservative on purpose: better a shorter quiet list than volleyball/fencing under a football heading.

var TOPIC_SLUGS = [
  'الاتحاد-السعودي-لكرة-القدم',
  'الاتحاد-الأوروبي-لكرة-القدم',
  'الاتحاد-الدولي-لكرة-القدم',
  'الاتحاد-الآسيوي-لكرة-القدم'
];
var FOOTBALL_MARKERS = ['قدم', 'دوري', 'هدف', 'أهداف', 'اهداف', 'مباراة', 'مباريات', 'نادي', 'لاعب', 'كأس', 'مهاجم', 'حارس', 'مدرب'];
var NON_FOOTBALL_MARKERS = ['طائرة', 'فروسية', 'خيل', 'قفز', 'سيف', 'ملاكمة', 'مصارعة', 'جولف', 'تنس', 'سباحة', 'أشواط', 'اشواط', 'صقور', 'ميدالية', 'سلة', 'يد'];

function fetchJson(url, key) {
  return fetch(url, { headers: { 'x-api-key': key, 'accept': 'application/json' } })
    .then(function (r) { if (!r.ok) throw new Error('upstream ' + r.status); return r.json(); });
}

function mapItem(a) {
  return {
    id: a.id,
    title: a.title,
    link: a.canonical_url || (a.attribution && a.attribution.url) || '',
    desc: a.summary || '',
    ts: a.published_at,
    source: (a.attribution && a.attribution.text) || 'المصدر: صحيفة عاجل'
  };
}

function hasNonFootballMarker(text) {
  for (var i = 0; i < NON_FOOTBALL_MARKERS.length; i++) {
    if (text.indexOf(NON_FOOTBALL_MARKERS[i]) !== -1) return true;
  }
  return false;
}

function isFootball(a) {
  var text = ((a.title || '') + ' ' + (a.summary || ''));
  if (hasNonFootballMarker(text)) return false;
  for (var j = 0; j < FOOTBALL_MARKERS.length; j++) {
    if (text.indexOf(FOOTBALL_MARKERS[j]) !== -1) return true;
  }
  return false;
}

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 's-maxage=300, stale-while-revalidate=600');
  res.setHeader('Access-Control-Allow-Origin', '*');

  var key = process.env.AJEL_API_KEY;
  if (!key) {
    res.status(503).json({ items: [], error: 'news not configured' });
    return;
  }

  try {
    var allowed = function (a) { return !a.usage || a.usage.republication_allowed !== false; };
    var sportsUrl = 'https://ajel.sa/api/wire/v1/latest?language=ar&section=sports&limit=30';
    var fetches = [fetchJson(sportsUrl, key).catch(function () { return { data: [] }; })]
      .concat(TOPIC_SLUGS.map(function (slug) {
        return fetchJson('https://ajel.sa/api/wire/v1/topics/' + encodeURIComponent(slug) + '/articles?limit=10', key)
          .catch(function () { return { data: [] }; });
      }));
    var results = await Promise.all(fetches);
    var sportsItems = (results[0].data || []).filter(allowed).filter(isFootball);
    var topicItems = [];
    for (var i = 1; i < results.length; i++) {
      // Topic feeds are football-curated but not pure (a FIFA topic item can be
      // show jumping if FIFA is mentioned), so the exclusion list applies to them too.
      topicItems = topicItems.concat((results[i].data || []).filter(allowed).filter(function (a) {
        return !hasNonFootballMarker((a.title || '') + ' ' + (a.summary || ''));
      }));
    }
    var seen = {};
    var merged = topicItems.concat(sportsItems).filter(function (a) {
      var k = a.id || a.canonical_url || a.title;
      if (!k || seen[k]) return false;
      seen[k] = true;
      return true;
    });
    merged.sort(function (a, b) {
      return String(b.published_at || '').localeCompare(String(a.published_at || ''));
    });
    var items = merged.slice(0, 20).map(mapItem);
    res.status(200).json({ items: items, checkedAt: new Date().toISOString() });
  } catch (e) {
    res.status(502).json({ items: [], error: 'upstream unavailable' });
  }
};
