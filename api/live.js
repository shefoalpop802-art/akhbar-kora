// Vercel serverless route: normalized match-state feed for akhbar-kora.
// Two modes, always stated honestly in the response:
//   premium-livescore: TSDB v2 livescore per league (needs env TSDB_API_KEY, a paid
//     premium key). Provides in-play minute + score with the provider's 2-min updates.
//   free-fixtures: TSDB free-key past/next event lists. Fixtures/results only —
//     per-match lag is variable and large; this mode is NEVER presented as live.
// Request-triggered: no cron. Vercel edge caches each response (s-maxage) so
// visitors share one upstream fetch. End-to-end freshness = provider delay +
// edge cache age + poll interval; the response carries fetched_at and cache
// metadata so the client can show a real data-age, not a decorative timestamp.
var LEAGUES = [
  { id: '4829', name_ar: 'الدوري المصري', name: 'Egyptian Premier League' },
  { id: '4720', name_ar: 'دوري أبطال أفريقيا', name: 'CAF Champions League' },
  { id: '5057', name_ar: 'كأس الكونفدرالية الأفريقية', name: 'CAF Confederation Cup' }
];

var CACHE_S_MAXAGE = 60;
var CACHE_SWR = 120;

var STATE_LABELS_AR = {
  in: 'مباشر', post: 'انتهت', pre: 'لم تبدأ',
  postponed: 'مؤجلة', cancelled: 'ملغاة', suspended: 'متوقفة مؤقتًا',
  unknown: 'الحالة غير متاحة'
};

// Mirrors the validated client-side evState(): explicit codes only.
// Never infer finished/live from an unknown or missing status.
function evState(status, homeScore, awayScore) {
  var s = (status || '').trim();
  var hasScore = !(homeScore === null || homeScore === undefined || homeScore === '' ||
                   awayScore === null || awayScore === undefined || awayScore === '');
  if (s === 'FT' || s === 'AET' || s === 'PEN' || s === 'Match Finished') return 'post';
  if (s === '1H' || s === 'HT' || s === '2H' || s === 'ET' || s === 'BT' || s === 'P' || s === 'LIVE') return 'in';
  if (s === 'PST' || s === 'Postponed' || s === 'POSTP') return 'postponed';
  if (s === 'CANC' || s === 'Cancelled' || s === 'ABD' || s === 'Abandoned') return 'cancelled';
  if (s === 'SUSP' || s === 'Suspended' || s === 'INT' || s === 'Interrupted') return 'suspended';
  if (s === 'NS' || s === 'TBD' || s === 'Not Started') return 'pre';
  if (s === '') return hasScore ? 'post' : 'pre';
  return 'unknown';
}

function normEvent(e, lg, minute) {
  var state = evState(e.strStatus, e.intHomeScore, e.intAwayScore);
  return {
    event_id: e.idEvent || null,
    league_id: lg.id,
    league_ar: lg.name_ar,
    home: e.strHomeTeam || '',
    away: e.strAwayTeam || '',
    home_score: (e.intHomeScore === '' || e.intHomeScore === undefined) ? null : e.intHomeScore,
    away_score: (e.intAwayScore === '' || e.intAwayScore === undefined) ? null : e.intAwayScore,
    state: state,
    state_ar: STATE_LABELS_AR[state],
    minute: (state === 'in' && minute) ? minute : null,
    kickoff_utc: e.dateEvent ? (e.dateEvent + 'T' + ((e.strTime && e.strTime !== '00:00:00') ? e.strTime : '12:00:00') + 'Z') : null
  };
}

async function fetchJson(url, headers) {
  var r = await fetch(url, { headers: headers || { 'User-Agent': 'akhbar-kora/1.0' } });
  var text = await r.text();
  try { return { status: r.status, json: JSON.parse(text) }; }
  catch (e) { return { status: r.status, json: null }; }
}

// Premium path: v2 livescore per league. Returns null when the key is missing
// or rejected — never silently downgrade premium intent into stale fixtures.
async function premiumLeague(lg, key) {
  var u = 'https://www.thesportsdb.com/api/v2/json/livescore.php?l=' + lg.id;
  var r = await fetchJson(u, { 'x-api-key': key, 'User-Agent': 'akhbar-kora/1.0' });
  if (r.status !== 200 || !r.json) return { error: true, status: r.status, league: lg };
  var rows = r.json.livescore || r.json.events || [];
  return { matches: rows.map(function (e) { return normEvent(e, lg, e.strProgress || null); }) };
}

// Free path: past/next event lists per league (the same shape the site's
// validated strip already consumes). Explicitly fixtures/results mode.
async function freeLeague(lg) {
  var base = 'https://www.thesportsdb.com/api/v1/json/123/';
  var past = await fetchJson(base + 'eventspastleague.php?id=' + lg.id).catch(function () { return null; });
  var next = await fetchJson(base + 'eventsnextleague.php?id=' + lg.id).catch(function () { return null; });
  var seen = {}, out = [];
  [past, next].forEach(function (block) {
    var evs = (block && block.json && block.json.events) || [];
    evs.forEach(function (e) {
      if (!e.idEvent || seen[e.idEvent]) return;
      if (String(e.idLeague) !== lg.id) return;
      seen[e.idEvent] = 1;
      out.push(normEvent(e, lg, null));
    });
  });
  return { matches: out };
}

module.exports = async function handler(req, res) {
  var key = process.env.TSDB_API_KEY || '';
  var fetchedAt = new Date().toISOString();
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 's-maxage=' + CACHE_S_MAXAGE + ', stale-while-revalidate=' + CACHE_SWR);

  if (key) {
    var results = await Promise.all(LEAGUES.map(function (lg) { return premiumLeague(lg, key); }));
    if (results.some(function (r) { return r.error; })) {
      // Key rejected or upstream failed: say so. Do not serve fixtures as a
      // substitute for the paid live feed without labeling the downgrade.
      res.status(502).json({
        mode: 'premium-unavailable',
        fetched_at: fetchedAt,
        cache: { s_maxage: CACHE_S_MAXAGE, stale_while_revalidate: CACHE_SWR },
        error: 'premium livescore rejected or unreachable; no data served',
        note_ar: 'مصدر النتائج المباشرة المدفوع غير متاح حاليًا'
      });
      return;
    }
    var all = [];
    results.forEach(function (r) { all = all.concat(r.matches); });
    res.status(200).json({
      mode: 'premium-livescore',
      fetched_at: fetchedAt,
      cache: { s_maxage: CACHE_S_MAXAGE, stale_while_revalidate: CACHE_SWR },
      provider_delay: 'TSDB premium 2-min livescore (provider-stated interval)',
      matches: all,
      note_ar: 'نتائج مباشرة من مصدر مدفوع مرخّص للعرض العام'
    });
    return;
  }

  var freeResults = await Promise.all(LEAGUES.map(freeLeague));
  var matches = [];
  freeResults.forEach(function (r) { matches = matches.concat(r.matches); });
  res.status(200).json({
    mode: 'free-fixtures',
    fetched_at: fetchedAt,
    cache: { s_maxage: CACHE_S_MAXAGE, stale_while_revalidate: CACHE_SWR },
    matches: matches,
    note_ar: 'مواعيد ونتائج من المصدر المجاني — تحديثها غير لحظي وليست تغطية مباشرة'
  });
};
