import test from 'node:test';
import assert from 'node:assert/strict';

process.env.SESSION_SECRET = 'test-secret-mindestens-16-zeichen';
process.env.TOKEN_ENC_KEY = 'test-enc-key-mindestens-16-zeichen';
process.env.BASE_CURRENCY = 'EUR';

const { archiviere, archivSichten, leeresArchiv, ARCHIV_AB_TAGEN } = await import('../archiv.js');
const { buildSummary } = await import('../summary.js');
const { emptyHistory } = await import('../collect.js');
const { mitArchiv, vervollstaendige } = await import('../../client/src/analyse.js');

const FX = { base: 'EUR', date: '2026-12-07', rates: { EUR: 1, USD: 1.25 } };
const tagPlus = (ymd, n) => new Date(Date.parse(`${ymd}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);

// Ein Verlauf mit einem alten und einem jungen Tag je Ebene.
function verlauf(heute) {
  const alt = tagPlus(heute, -200), jung = tagPlus(heute, -10);
  const h = emptyHistory();
  h.daily.admob = { [alt]: { EUR: 4 }, [jung]: { EUR: 1 } };
  h.apps.admob = { 'ca~1': { name: 'Swaply', platform: 'ios', daily: { [alt]: { EUR: 4 }, [jung]: { EUR: 1 } }, kz: { [alt]: [2000, 20], [jung]: [500, 5] } } };
  h.balances = { [tagPlus(heute, -100)]: { wise: [] }, [tagPlus(heute, -1)]: { wise: [] } };
  return { h, alt, jung };
}

test('Archivieren: alte Tage wandern genau einmal, App-Angaben bleiben im jungen Teil', () => {
  const heute = '2026-12-07';
  const { h, alt, jung } = verlauf(heute);
  const a = leeresArchiv();
  assert.equal(archiviere(h, a, { heute }), true);
  assert.equal(a.bis, tagPlus(heute, -ARCHIV_AB_TAGEN));
  assert.deepEqual(h.daily.admob, { [jung]: { EUR: 1 } });
  assert.deepEqual(a.daily.admob, { [alt]: { EUR: 4 } });
  assert.deepEqual(Object.keys(h.apps.admob['ca~1'].daily), [jung]);
  assert.equal(h.apps.admob['ca~1'].name, 'Swaply', 'Name und Plattform bleiben, sonst fehlt die Zeile in der Zusammenfassung');
  assert.deepEqual(a.apps.admob['ca~1'].kz, { [alt]: [2000, 20] });
  assert.equal(a.apps.admob['ca~1'].platform, 'ios');
  // Kontostände schon nach 62 Tagen.
  assert.deepEqual(Object.keys(h.balances), [tagPlus(heute, -1)]);
  assert.deepEqual(Object.keys(a.balances), [tagPlus(heute, -100)]);

  // Nichts mehr zu verschieben: kein Schreiben nötig.
  assert.equal(archiviere(h, a, { heute }), false);

  // Ein Nachholen bringt den alten Tag noch einmal mit anderem Betrag: er ersetzt den im Archiv.
  h.daily.admob[alt] = { EUR: 4.5 };
  assert.equal(archiviere(h, a, { heute }), true);
  assert.deepEqual(a.daily.admob[alt], { EUR: 4.5 });
  assert.equal(h.daily.admob[alt], undefined);

  // Nach zwei Jahren fällt ein Tag ganz heraus.
  a.daily.admob['2020-01-01'] = { EUR: 1 };
  archiviere(h, a, { heute });
  assert.equal(a.daily.admob['2020-01-01'], undefined);
});

test('Zusammenfassung mit Archiv: Monate über die Grenze, kein Tag doppelt', () => {
  const heute = new Date().toISOString().slice(0, 10);
  const { h, alt, jung } = verlauf(heute);
  const a = leeresArchiv();
  archiviere(h, a, { heute });
  const { monate, tage } = archivSichten(a, FX, 'stand-1');

  // Ein Lauf brach ab, nachdem das Archiv geschrieben war: der alte Tag steht noch in history.
  h.daily.admob[alt] = { EUR: 4 };
  h.apps.admob['ca~1'].daily[alt] = { EUR: 4 };
  const s = buildSummary(h, FX, null, new Date(), monate);
  const monat = (d) => s.monthly.find((m) => m.month === d.slice(0, 7));
  assert.equal(monat(alt).total, 4, 'der alte Tag zählt nur einmal, aus dem Archiv');
  assert.ok(monat(jung).total >= 1);
  assert.deepEqual(s.archiv, { stand: 'stand-1', bis: a.bis });
  assert.equal(s.bySource.admob.tage[alt], undefined, 'Tageswerte der Zusammenfassung bleiben jung');

  // Die App fügt beide Teile wieder zusammen; die Zeilen finden sich über denselben Schlüssel.
  vervollstaendige(s);
  mitArchiv(s, tage);
  const app = s.apps.find((x) => x.name.startsWith('Swaply'));
  assert.equal(app.tage[alt], 4);
  assert.equal(app.tage[jung], 1);
  assert.equal(app.sources[0].tage[alt], 4);
  assert.deepEqual(app.kz[alt], [2000, 20]);
  assert.equal(s.bySource.admob.tage[alt], 4);
});

test('Archiv-Tage: bis zur Grenze zählt nur das Archiv, danach nur der junge Teil', () => {
  const s = {
    baseCurrency: 'EUR',
    bySource: { admob: { tage: { '2026-08-01': 9, '2026-08-02': 2 } } },
    apps: [{ key: 'x', tage: { '2026-08-02': 2 }, sources: [{ id: 'admob', tage: { '2026-08-02': 2 } }] }],
  };
  mitArchiv(s, {
    bis: '2026-08-01', base: 'EUR',
    quellen: { admob: { '2026-07-31': 3, '2026-08-01': 1, '2026-08-02': 99 } },
    apps: { x: { quellen: { admob: { '2026-08-01': 1 }, adsense: { '2026-08-01': 50 } } } },
  });
  assert.deepEqual(s.bySource.admob.tage, { '2026-07-31': 3, '2026-08-01': 1, '2026-08-02': 2 });
  // AdSense zählt bei der App nicht mit, weil die Zusammenfassung ihr die Quelle nicht zuordnet.
  assert.deepEqual(s.apps[0].tage, { '2026-08-01': 1, '2026-08-02': 2 });
  // Andere Anzeigewährung: das Archiv passt nicht, die App zeigt nur den jungen Teil.
  const t = { baseCurrency: 'USD', bySource: { admob: { tage: {} } }, apps: [] };
  mitArchiv(t, { bis: '2026-08-01', base: 'EUR', quellen: { admob: { '2026-07-31': 3 } } });
  assert.deepEqual(t.bySource.admob.tage, {});
});

test('AdMob holt beim ersten vollen Lauf ein Jahr nach, sonst 60 Tage', async () => {
  const { fetchData } = await import('../sources/admob.js');
  const spannen = [];
  const google = (lehntAb) => ({
    fetch: async (url, init) => {
      if (url.includes('/apps')) return { apps: [] };
      const { startDate: s, endDate: e } = JSON.parse(init.body).reportSpec.dateRange;
      const tage = Math.round((Date.UTC(e.year, e.month - 1, e.day) - Date.UTC(s.year, s.month - 1, s.day)) / 86400000);
      spannen.push(tage);
      if (lehntAb && tage > 100) throw new Error('Zeitraum zu lang');
      return [{ header: { localizationSettings: { currencyCode: 'EUR' } } }, { footer: {} }];
    },
  });
  await fetchData({ eintrag: { ADMOB_PUBLISHER_ID: 'pub-1' }, google: google(false), nachholen: true });
  assert.deepEqual(spannen, [400]);
  spannen.length = 0;
  await fetchData({ eintrag: { ADMOB_PUBLISHER_ID: 'pub-1' }, google: google(true), nachholen: true });
  assert.deepEqual(spannen, [400, 60], 'lehnt AdMob ab, zählt wenigstens der übliche Abruf');
  spannen.length = 0;
  await fetchData({ eintrag: { ADMOB_PUBLISHER_ID: 'pub-1' }, google: google(false) });
  assert.deepEqual(spannen, [60]);
});

// Ein Redis im Speicher (GET, MGET, SET mit NX, DEL), wie in core.test.js.
function redisAttrappe(daten = new Map()) {
  const befehle = [];
  const fetchAlt = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    if (!String(url).startsWith('https://redis.example')) {
      return new Response(JSON.stringify({ date: '2026-10-04', rates: { USD: 1.1 } }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    const [cmd, ...args] = JSON.parse(init.body);
    befehle.push([cmd, ...args].join(' '));
    let result = null;
    if (cmd === 'GET') result = daten.get(args[0]) ?? null;
    else if (cmd === 'MGET') result = args.map((k) => daten.get(k) ?? null);
    else if (cmd === 'DEL') { daten.delete(args[0]); result = 1; }
    else if (cmd === 'SET') {
      if (args.includes('NX') && daten.has(args[0])) result = null;
      else { daten.set(args[0], args[1]); result = 'OK'; }
    }
    return new Response(JSON.stringify({ result }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  return { daten, befehle, zurueck: () => { globalThis.fetch = fetchAlt; } };
}

test('Nur der volle Lauf archiviert; der leichte liest bloß die Monatssummen; /api/archiv liefert die Tage', async () => {
  const alt = { url: process.env.KV_REST_API_URL, tok: process.env.KV_REST_API_TOKEN };
  process.env.KV_REST_API_URL = 'https://redis.example';
  process.env.KV_REST_API_TOKEN = 'geheim';
  const r = redisAttrappe();
  const u = { id: 'u9', email: 'ar@example.com', pwv: 1, settings: {} };
  const heute = new Date().toISOString().slice(0, 10);
  try {
    const { runCollect } = await import('../collect.js');
    const { default: archiv } = await import('../handlers/archiv.js');
    const { neuesRes } = await import('../../worker/index.js');
    const { makeToken, COOKIE } = await import('../auth.js');
    const { h, alt: altTag } = verlauf(heute);
    r.daten.set('user:u9', JSON.stringify(u));
    r.daten.set('u:u9:history', JSON.stringify(h));

    await runCollect({ user: u, notify: false, nurLeicht: true });
    assert.ok(!r.befehle.some((b) => b.includes('u:u9:archiv ') || b.endsWith('u:u9:archiv')), 'der Worker fasst das rohe Archiv nie an');
    assert.ok(r.befehle.includes('GET u:u9:archiv_monate'));
    assert.ok(JSON.parse(r.daten.get('u:u9:history')).daily.admob[altTag], 'ohne vollen Lauf bleibt alles in history');

    await runCollect({ user: u, notify: false, nurLeicht: false });
    for (const k of ['u:u9:archiv', 'u:u9:archiv_monate', 'u:u9:archiv_tage']) assert.ok(r.daten.has(k), k);
    assert.equal(JSON.parse(r.daten.get('u:u9:history')).daily.admob[altTag], undefined);
    const z = JSON.parse(r.daten.get('u:u9:zusammenfassung').split('\n').slice(1).join('\n'));
    assert.equal(z.monthly.find((m) => m.month === altTag.slice(0, 7)).total, 4, 'die Monatsreihe kennt den archivierten Tag');

    // Danach wieder ein leichter Lauf: Monatssummen weiter richtig, das Archiv bleibt unberührt.
    r.befehle.length = 0;
    await runCollect({ user: u, notify: false, nurLeicht: true });
    assert.ok(!r.befehle.some((b) => b.startsWith('SET u:u9:archiv')));
    const z2 = JSON.parse(r.daten.get('u:u9:zusammenfassung').split('\n').slice(1).join('\n'));
    assert.equal(z2.monthly.find((m) => m.month === altTag.slice(0, 7)).total, 4);
    assert.equal(z2.archiv.bis, tagPlus(heute, -ARCHIV_AB_TAGEN));

    const res = neuesRes();
    await archiv({ method: 'GET', headers: { cookie: `${COOKIE}=${makeToken(u)}` }, query: {} }, res);
    assert.equal(res.statusCode, 200);
    const tage = JSON.parse(res.body);
    assert.equal(tage.quellen.admob[altTag], 4);
    assert.equal(tage.stand, z2.archiv.stand);
  } finally {
    r.zurueck();
    if (alt.url === undefined) delete process.env.KV_REST_API_URL; else process.env.KV_REST_API_URL = alt.url;
    if (alt.tok === undefined) delete process.env.KV_REST_API_TOKEN; else process.env.KV_REST_API_TOKEN = alt.tok;
  }
});
