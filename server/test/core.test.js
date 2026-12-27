import test from 'node:test';
import assert from 'node:assert/strict';

process.env.SESSION_SECRET = 'test-secret-mindestens-16-zeichen';
process.env.TOKEN_ENC_KEY = 'test-enc-key-mindestens-16-zeichen';
process.env.BASE_CURRENCY = 'EUR';

const { makeToken, verifyToken, parseCookies, cookieHeader, COOKIE } = await import('../auth.js');
const { encrypt, decrypt } = await import('../crypto.js');
const { toBase } = await import('../fx.js');
const { mergeSource, mergeApps, pruneHistory, emptyHistory, leereMonate, vereine } = await import('../collect.js');
const { buildSummary } = await import('../summary.js');
const { formatDaily } = await import('../notify.js');
const { makeState, verifyState, makeTicket, verifyTicket } = await import('../google/oauth.js');
const { hashPassword, checkPassword, passwordProblem, normEmail, emailOk } = await import('../users.js');
const { maskiere, beschriftung } = await import('../quellen.js');
const { byId } = await import('../sources/index.js');

const USER = { id: 'abc123', pwv: 1 };

const FX = { base: 'EUR', date: '2026-09-02', rates: { EUR: 1, USD: 1.25, CHF: 0.95 } };

test('Sitzungs-Token: gültig, abgelaufen, manipuliert, trägt Konto und Passwort-Version', () => {
  const t = makeToken(USER, 1_000_000);
  assert.deepEqual(verifyToken(t, 1_000_000 + 1000), { id: 'abc123', pwv: 1 });
  assert.equal(verifyToken(t, 1_000_000 + 31 * 86400000), null);
  assert.equal(verifyToken(t.slice(0, -2) + 'xx', 1_000_000), null);
  assert.equal(verifyToken(t.replace('abc123.1.', 'abc123.2.'), 1_000_000), null); // andere pwv, gleiche Signatur
  assert.equal(verifyToken('', 0), null);
  assert.equal(parseCookies(`a=1; ${COOKIE}=${t}`)[COOKIE], t);
  assert.match(cookieHeader('abc', { maxAgeSec: 10, secure: true }), /HttpOnly; SameSite=Lax; Max-Age=10; Secure/);
});

test('Verschlüsselung hin und zurück, Manipulation fliegt auf', () => {
  const enc = encrypt('refresh-token-123');
  assert.notEqual(enc, 'refresh-token-123');
  assert.equal(decrypt(enc), 'refresh-token-123');
  const [iv, tag, data] = enc.split('.');
  assert.throws(() => decrypt([iv, tag, Buffer.from('xxxx').toString('base64')].join('.')));
});

test('Google-State signiert, zeitlich begrenzt, trägt Konto und Herkunft', () => {
  const s = makeState('abc123', { native: true });
  assert.equal(verifyState(s).u, 'abc123');
  assert.equal(verifyState(s).native, true);
  assert.equal(verifyState(makeState('abc123')).native, false);
  assert.equal(verifyState(s + 'x'), null);
  assert.equal(verifyState(''), null);
  // Ticket für die App: nur als Ticket gültig, nicht als State und umgekehrt
  const t = makeTicket('abc123');
  assert.equal(verifyTicket(t).u, 'abc123');
  assert.equal(verifyTicket(s), null);
});

test('Passwörter: scrypt-Hash, Prüfung, Mindestlänge', () => {
  const h = hashPassword('sehr-geheim-123');
  assert.notEqual(h, 'sehr-geheim-123');
  assert.notEqual(hashPassword('sehr-geheim-123'), h); // eigenes Salt je Hash
  assert.ok(checkPassword('sehr-geheim-123', h));
  assert.ok(!checkPassword('sehr-geheim-124', h));
  assert.ok(!checkPassword('sehr-geheim-123', 'kaputt'));
  assert.ok(!checkPassword(undefined, h));
  assert.match(passwordProblem('kurz'), /mindestens 10/);
  assert.equal(passwordProblem('lang-genug-passwort'), null);
  assert.equal(normEmail('  Max@Example.COM '), 'max@example.com');
  assert.ok(emailOk('max@example.com'));
  assert.ok(!emailOk('max@example'));
  assert.ok(!emailOk('kein-at'));
});

test('Eintrag maskiert: Geheimnisse nur mit Endung, Rest im Klartext', () => {
  const wise = byId('wise');
  const m = maskiere(wise, { id: 'e1', WISE_API_TOKEN: 'abcdefghijkl', WISE_PROFILE_ID: '4711' });
  assert.deepEqual(m.werte.WISE_API_TOKEN, { set: true, hint: '…ijkl' });
  assert.deepEqual(m.werte.WISE_PROFILE_ID, { set: true, value: '4711' });
  assert.equal(m.vollstaendig, true);
  // Ein halber Eintrag ist als solcher erkennbar, blockiert aber nichts.
  assert.equal(maskiere(wise, { id: 'e2', WISE_API_TOKEN: 'x' }).vollstaendig, false);
  // Ohne eigenen Namen dient ein Pflichtwert als Beschriftung - aber niemals ein
  // geheimer: der Wise-Token darf nicht als Überschrift auf dem Schirm stehen.
  assert.equal(beschriftung(wise, { WISE_API_TOKEN: 'geheim-token', WISE_PROFILE_ID: '4711' }), '4711');
  assert.equal(beschriftung(wise, { WISE_API_TOKEN: 'geheim-token' }, 1), 'Wise 2');
  assert.equal(beschriftung(wise, { label: 'Firma' }), 'Firma');
  // Auch beim App Store, wo der private Schlüssel das erste Geheimnis ist.
  assert.equal(beschriftung(byId('appstore'), { ASC_PRIVATE_KEY: 'sehr-geheim', ASC_KEY_ID: 'K1' }), 'K1');
});

test('Wechselkurs: Basis, Fremdwährung, unbekannt', () => {
  assert.equal(toBase(10, 'EUR', FX), 10);
  assert.equal(toBase(12.5, 'usd', FX), 10);
  assert.equal(toBase(5, 'JPY', FX), null);
  assert.equal(toBase(null, 'EUR', FX), null);
});

function sampleHistory() {
  const h = emptyHistory();
  const today = '2026-09-02';
  mergeSource(h, 'admob', { daily: [{ date: '2026-09-01', amount: 12.5, currency: 'USD' }, { date: '2026-08-15', amount: 25, currency: 'USD' }] }, today);
  mergeSource(h, 'appstore', { daily: [{ date: '2026-09-01', amount: 4, currency: 'EUR' }, { date: '2026-09-01', amount: 2.5, currency: 'USD' }],
    payouts: [{ month: '2026-07', amount: 100, currency: 'USD' }] }, today);
  mergeSource(h, 'play', { daily: [{ date: '2026-09-01', amount: 1, currency: 'EUR' }, { date: '2026-09-01', amount: 2, currency: 'EUR' }] }, today);
  mergeSource(h, 'wise', { balances: [{ amount: 200, currency: 'EUR' }, { amount: 125, currency: 'USD' }] }, today);
  mergeSource(h, 'adsense', { balance: { amount: 30, currency: 'EUR', label: 'Offen' } }, today);
  h.sources.admob = { status: 'ok' }; h.sources.appstore = { status: 'ok' }; h.sources.play = { status: 'ok' }; h.sources.wise = { status: 'ok' };
  h.sources.adsense = { status: 'error', lastError: 'kaputt' };
  return h;
}

test('Verlauf mischen: gleiche Währung am Tag summiert, mehrere Währungen getrennt', () => {
  const h = sampleHistory();
  assert.deepEqual(h.daily.play['2026-09-01'], { EUR: 3 });
  assert.deepEqual(h.daily.appstore['2026-09-01'], { EUR: 4, USD: 2.5 });
  assert.deepEqual(h.payouts.appstore, { '2026-07': { USD: 100 } });
  assert.equal(h.balances['2026-09-02'].wise.length, 2);
  // erneuter Abruf ersetzt den Tageswert statt zu verdoppeln
  mergeSource(h, 'play', { daily: [{ date: '2026-09-01', amount: 5, currency: 'EUR' }] }, '2026-09-03');
  assert.deepEqual(h.daily.play['2026-09-01'], { EUR: 5 });
});

test('Zusammenfassung: Summen in EUR, Abo-Umsatz aus Stores, Konten und Auszahlungen', () => {
  const s = buildSummary(sampleHistory(), FX, { collectedAt: '2026-09-02T06:00:00Z' }, new Date('2026-09-02T12:00:00Z'));
  assert.equal(s.subsSource, 'stores');
  // gestern: admob 10 + appstore (4 + 2) + play 3 = 19
  assert.equal(s.kpis.yesterday, 19);
  assert.equal(s.kpis.month, 19);
  assert.equal(s.kpis.lastMonth, 20); // admob 25 USD im August
  assert.equal(s.bySource.admob.yesterday, 10);
  assert.equal(s.bySource.appstore.countsInTotal, true);
  assert.equal(s.accountsEur, 300);
  assert.equal(s.openEur, 30);
  assert.deepEqual(s.payouts[0], { source: 'appstore', label: 'App Store', month: '2026-07', amount: 100, currency: 'USD', eur: 80 });
  assert.equal(s.series.length, 90);
  assert.equal(s.series.at(-2).total, 19);
  assert.equal(s.monthly.at(-1).total, 19);
  assert.equal(s.bySource.adsense.status, 'error');
  assert.equal(s.bySource.revenuecat.status, 'unconfigured');
  const text = formatDaily(s);
  assert.match(text, /Gestern: 19,00 €/);
  assert.match(text, /Konten \(Wise\/PayPal\): 300,00 €/);
  assert.match(text, /AdSense: kaputt/);
});

test('RevenueCat-Tageswerte haben Vorrang vor Store-Erlösen', () => {
  const h = sampleHistory();
  mergeSource(h, 'revenuecat', { daily: [{ date: '2026-09-01', amount: 50, currency: 'EUR' }] }, '2026-09-02');
  const s = buildSummary(h, FX, null, new Date('2026-09-02T12:00:00Z'));
  assert.equal(s.subsSource, 'revenuecat');
  assert.equal(s.kpis.yesterday, 60); // admob 10 + rc 50
  assert.equal(s.bySource.appstore.countsInTotal, false);
});

test('App-Aufschlüsselung: gleiche App aus zwei Quellen wird eine Zeile', () => {
  const h = sampleHistory();
  mergeApps(h, 'admob', { apps: [
    { id: 'ca~11', name: 'Swaply', date: '2026-09-01', amount: 6, currency: 'USD' },
    { id: 'ca~22', name: 'Mahjong Royale', date: '2026-09-01', amount: 5, currency: 'EUR' },
  ] }, '2026-09-02');
  mergeApps(h, 'appstore', { apps: [{ id: '123', name: 'Swaply ', date: '2026-09-01', amount: 4, currency: 'EUR' }] }, '2026-09-02');
  const s = buildSummary(h, FX, null, new Date('2026-09-02T12:00:00Z'));
  // Ein Icon aus einer der Quellen genügt für die zusammengeführte App.
  h.apps.admob['ca~11'].icon = 'https://icon.example/swaply.png';
  const swaply = buildSummary(h, FX, null, new Date('2026-09-02T12:00:00Z')).apps.find((a) => a.key === 'swaply');
  assert.equal(swaply.icon, 'https://icon.example/swaply.png');
  assert.equal(swaply.yesterday, 8.8); // 6 USD = 4,80 € + 4 €
  assert.deepEqual(swaply.sources.map((q) => q.id).sort(), ['admob', 'appstore']);
  // Je Quelle stehen dieselben Zeiträume bereit wie für die App, damit die
  // Anzeige zwischen 7 Tagen, 30 Tagen und Monat umschalten kann.
  const admob = swaply.sources.find((q) => q.id === 'admob');
  assert.equal(admob.yesterday, 4.8);
  assert.equal(admob.d7, 4.8);
  assert.equal(admob.d30, 4.8);
  assert.equal(swaply.sources.find((q) => q.id === 'appstore').yesterday, 4);
  // sortiert nach 30-Tage-Summe
  assert.deepEqual(s.apps.map((a) => a.name), ['Swaply', 'Mahjong Royale']);
  // Sobald RevenueCat Tageswerte liefert, zählen die Store-Erlöse nicht mehr mit -
  // dann darf die App-Aufschlüsselung sie auch nicht doppelt zeigen.
  mergeSource(h, 'revenuecat', { daily: [{ date: '2026-09-01', amount: 50, currency: 'EUR' }] }, '2026-09-02');
  const s2 = buildSummary(h, FX, null, new Date('2026-09-02T12:00:00Z'));
  const swaply2 = s2.apps.find((a) => a.key === 'swaply');
  assert.deepEqual(swaply2.sources.map((q) => q.id), ['admob']);
  assert.equal(swaply2.yesterday, 4.8);
});

test('App-Werte: neuer Abruf ersetzt den Tageswert', () => {
  const h = emptyHistory();
  mergeApps(h, 'admob', { apps: [{ id: 'ca~11', name: 'Swaply', date: '2026-09-01', amount: 6, currency: 'EUR' }] }, '2026-09-02');
  mergeApps(h, 'admob', { apps: [{ id: 'ca~11', name: 'Swaply', date: '2026-09-01', amount: 9, currency: 'EUR' }] }, '2026-09-03');
  assert.deepEqual(h.apps.admob['ca~11'].daily['2026-09-01'], { EUR: 9 });
  // zwei Zeilen im selben Lauf werden dagegen summiert
  mergeApps(h, 'admob', { apps: [
    { id: 'ca~11', name: 'Swaply', date: '2026-09-02', amount: 1, currency: 'EUR' },
    { id: 'ca~11', name: 'Swaply', date: '2026-09-02', amount: 2, currency: 'EUR' },
  ] }, '2026-09-03');
  assert.deepEqual(h.apps.admob['ca~11'].daily['2026-09-02'], { EUR: 3 });

  // Store-Kennung wird gemerkt, damit das Icon gefunden werden kann.
  mergeApps(h, 'admob', { apps: [{ id: 'ca~11', name: 'Swaply', date: '2026-09-03', amount: 1, currency: 'EUR', platform: 'android', storeId: 'com.swaply' }] }, '2026-09-04');
  assert.equal(h.apps.admob['ca~11'].platform, 'android');
  assert.equal(h.apps.admob['ca~11'].storeId, 'com.swaply');
});

test('Nicht umrechenbare Währungen: Betrag statt nur Kürzel', () => {
  const h = emptyHistory();
  // VND führt die EZB nicht - der Betrag darf nicht stillschweigend als 0 verschwinden.
  mergeSource(h, 'appstore', { daily: [
    { date: '2026-09-01', amount: 1250000, currency: 'VND' },
    { date: '2026-09-01', amount: 4, currency: 'EUR' },
  ] }, '2026-09-02');
  mergeSource(h, 'admob', { daily: [{ date: '2020-01-05', amount: 300000, currency: 'VND' }] }, '2026-09-02');
  const s = buildSummary(h, FX, null, new Date('2026-09-02T12:00:00Z'));
  const vnd = s.unconverted.find((u) => u.currency === 'VND');
  assert.equal(vnd.gesamt, 1550000);
  assert.equal(vnd.d30, 1250000); // der alte Tag von 2020 zählt nur in die Gesamtsumme
  // Die umrechenbare Hälfte zählt weiter ganz normal mit.
  assert.equal(s.bySource.appstore.yesterday, 4);

  // Eine Währung ohne Erlös (Gratis-Downloads) ist keine Lücke und wird nicht gemeldet.
  const h2 = emptyHistory();
  mergeSource(h2, 'appstore', { daily: [{ date: '2026-09-01', amount: 0, currency: 'VND' }] }, '2026-09-02');
  assert.deepEqual(buildSummary(h2, FX, null, new Date('2026-09-02T12:00:00Z')).unconverted, []);
});

test('Letzter gemeldeter Tag: gemeldete Null ist nicht dasselbe wie keine Meldung', () => {
  const h = emptyHistory();
  // AdMob meldet bis zum 01.09. und liefert für den 01. eine echte Null.
  mergeSource(h, 'admob', { daily: [
    { date: '2026-08-31', amount: 2, currency: 'EUR' },
    { date: '2026-09-01', amount: 0, currency: 'EUR' },
  ] }, '2026-09-03');
  // AdSense ist einen Tag weiter.
  mergeSource(h, 'adsense', { daily: [{ date: '2026-09-02', amount: 1.5, currency: 'EUR' }] }, '2026-09-03');
  const s = buildSummary(h, FX, null, new Date('2026-09-03T12:00:00Z'));

  // Der jüngste gemeldete Tag über alle zählenden Quellen, nicht der jüngste mit Umsatz.
  assert.equal(s.lastDayDate, '2026-09-02');
  assert.equal(s.kpis.lastDay, 1.5);
  // Je Quelle ihr eigener letzter Tag - AdMob mit einer echten Null.
  assert.equal(s.bySource.admob.lastDayDate, '2026-09-01');
  assert.equal(s.bySource.admob.lastDay, 0);
  // Eine Quelle ohne jede Meldung bleibt null statt 0 - das unterscheidet die Anzeige.
  assert.equal(s.bySource.play.lastDayDate, null);
  assert.equal(s.bySource.play.lastDay, null);
  // Am 02.09. hatte AdMob noch nichts gemeldet; die Kachel nennt das, statt Vollständigkeit vorzutäuschen.
  assert.deepEqual(s.lastDaySources, ['AdSense']);
  assert.deepEqual(s.lastDayFehlend, ['AdMob']);
});

test('Der laufende Tag wird getrennt ausgewiesen, mit wem er belegt ist', () => {
  const h = emptyHistory();
  mergeSource(h, 'admob', { daily: [
    { date: '2026-09-02', amount: 4, currency: 'EUR' },
    { date: '2026-09-03', amount: 0.75, currency: 'EUR' },
  ] }, '2026-09-03');
  // AdSense hat fuer heute noch nichts geliefert.
  mergeSource(h, 'adsense', { daily: [{ date: '2026-09-02', amount: 1, currency: 'EUR' }] }, '2026-09-03');
  const s = buildSummary(h, FX, null, new Date('2026-09-03T12:00:00Z'));

  assert.equal(s.todayDate, '2026-09-03');
  assert.equal(s.kpis.today, 0.75);
  // Die Anzeige muss sagen koennen, dass die Teilsumme nur von einer Quelle stammt.
  assert.deepEqual(s.todaySources, ['AdMob']);
  assert.deepEqual(s.todayFehlend, ['AdSense']);
  // Entscheidend: die Teilsumme von heute verschiebt die Vergleichsbasis nicht.
  // Sonst stuenden ein paar Stunden Umsatz neben vollen Tagen.
  assert.equal(s.lastDayDate, '2026-09-02');
  assert.equal(s.kpis.lastDay, 5);
  assert.equal(s.bySource.admob.lastDayDate, '2026-09-02');
});

test('Wer nur fuer heute gemeldet hat, hat noch keinen abgeschlossenen Tag', () => {
  const h = emptyHistory();
  mergeSource(h, 'admob', { daily: [{ date: '2026-09-03', amount: 0.4, currency: 'EUR' }] }, '2026-09-03');
  const s = buildSummary(h, FX, null, new Date('2026-09-03T12:00:00Z'));
  // Ein Strich ist hier ehrlicher als ein Tageswert, den es noch nicht fertig gibt.
  assert.equal(s.lastDayDate, null);
  assert.equal(s.kpis.lastDay, null);
  assert.equal(s.kpis.today, 0.4);
  assert.deepEqual(s.todaySources, ['AdMob']);
});

test('Ohne Meldung fuer heute bleibt die Liste leer statt null zu behaupten', () => {
  const h = emptyHistory();
  mergeSource(h, 'admob', { daily: [{ date: '2026-09-02', amount: 4, currency: 'EUR' }] }, '2026-09-03');
  const s = buildSummary(h, FX, null, new Date('2026-09-03T12:00:00Z'));
  assert.equal(s.kpis.today, 0);
  assert.deepEqual(s.todaySources, []);
  assert.deepEqual(s.todayFehlend, ['AdMob']);
});

test('Ohne jede Meldung bleibt der letzte Tag leer', () => {
  const s = buildSummary(emptyHistory(), FX, null, new Date('2026-09-03T12:00:00Z'));
  assert.equal(s.lastDayDate, null);
  assert.equal(s.kpis.lastDay, null);
});

test('Verlauf beschneiden', () => {
  const h = emptyHistory();
  h.daily.admob = { '2020-01-01': { USD: 1 }, '2026-09-01': { USD: 1 } };
  h.balances = { '2020-01-01': {}, '2026-09-01': {} };
  pruneHistory(h, new Date('2026-09-02'));
  assert.deepEqual(Object.keys(h.daily.admob), ['2026-09-01']);
  assert.deepEqual(Object.keys(h.balances), ['2026-09-01']);
});

test('Basis-URL: PUBLIC_URL, sonst aus dem Request', async () => {
  const { baseUrl, redirectUri } = await import('../google/oauth.js');
  delete process.env.PUBLIC_URL;
  assert.equal(baseUrl({ headers: { host: 'app.vercel.app', 'x-forwarded-proto': 'https' } }), 'https://app.vercel.app');
  assert.equal(baseUrl({ headers: { host: 'localhost:3001' } }), 'http://localhost:3001');
  assert.equal(baseUrl(), 'http://localhost:3001');
  process.env.PUBLIC_URL = 'https://fest.example/';
  assert.equal(redirectUri({ headers: { host: 'egal' } }), 'https://fest.example/api/google/callback');
  delete process.env.PUBLIC_URL;
});

// ---- Native App: Bearer-Token und CORS -------------------------------------
const { isAuthed } = await import('../auth.js');
const { allowedOrigin, applyCors } = await import('../cors.js');

test('Bearer-Token zählt wie das Cookie', () => {
  const t = makeToken(USER);
  assert.ok(isAuthed({ headers: { authorization: `Bearer ${t}` } }));
  assert.ok(isAuthed({ headers: { cookie: `${COOKIE}=${t}` } }));
  assert.ok(!isAuthed({ headers: { authorization: 'Bearer kaputt.kaputt' } }));
  assert.ok(!isAuthed({ headers: { authorization: `Token ${t}` } }));
  assert.ok(!isAuthed({ headers: {} }));
});

function fakeRes() {
  const r = { headers: {}, code: null, ended: false };
  r.setHeader = (k, v) => { r.headers[k] = v; };
  r.status = (c) => { r.code = c; return r; };
  r.end = () => { r.ended = true; };
  return r;
}

test('CORS: nur App-Origins, Preflight wird beantwortet', () => {
  assert.ok(allowedOrigin('capacitor://localhost'));
  assert.ok(allowedOrigin('https://localhost'));
  assert.ok(!allowedOrigin('https://boese.example'));
  assert.ok(!allowedOrigin(undefined));
  process.env.APP_ORIGINS = 'https://zweite.example/';
  assert.ok(allowedOrigin('https://zweite.example'));
  delete process.env.APP_ORIGINS;

  let res = fakeRes();
  assert.equal(applyCors({ method: 'OPTIONS', headers: { origin: 'capacitor://localhost' } }, res), true);
  assert.equal(res.code, 204);
  assert.ok(res.ended);
  assert.equal(res.headers['access-control-allow-origin'], 'capacitor://localhost');
  assert.match(res.headers['access-control-allow-headers'], /authorization/);

  res = fakeRes();
  assert.equal(applyCors({ method: 'GET', headers: { origin: 'https://boese.example' } }, res), false);
  assert.equal(res.headers['access-control-allow-origin'], undefined);

  res = fakeRes();
  assert.equal(applyCors({ method: 'GET', headers: {} }, res), false);
  assert.equal(res.code, null);
});

// ---- Mehrere Verbindungen und Einträge --------------------------------------
const { normalisiere } = await import('../google/oauth.js');
const { teileState, makeState: rcState, verifyState: rcVerify } = await import('../revenuecat/oauth.js');
const { speichereEintrag, loescheEintrag, eintraege: leseEintraege, konfiguration, nutztVerbindung } = await import('../quellen.js');

test('Google: die frühere Einzelverbindung wird zu einer Liste', () => {
  assert.deepEqual(normalisiere(null), { v: 2, verbindungen: [] });
  const alt = { refresh: 'x', scope: 'a b', email: 'ich@example.com', connectedAt: '2026-01-01' };
  const neu = normalisiere(alt);
  assert.equal(neu.v, 2);
  assert.equal(neu.verbindungen.length, 1);
  assert.equal(neu.verbindungen[0].id, 'g1');
  assert.equal(neu.verbindungen[0].email, 'ich@example.com');
  // Was schon Liste ist, bleibt unangetastet.
  assert.equal(normalisiere(neu), neu);
});

test('Einträge anlegen, ändern, löschen; Verbindung bleibt zugeordnet', async () => {
  const konto = { id: 'u2', config: null };
  await speichereEintrag(konto, 'admob', { ADMOB_PUBLISHER_ID: 'pub-1', google: 'gA', label: 'Privat' });
  await speichereEintrag(konto, 'admob', { ADMOB_PUBLISHER_ID: 'pub-2', google: 'gB' });
  let liste = leseEintraege(konfiguration(konto), 'admob');
  assert.equal(liste.length, 2);
  assert.equal(liste[0].label, 'Privat');
  assert.notEqual(liste[0].id, liste[1].id);

  // Ändern über die ID, nicht über die Position.
  await speichereEintrag(konto, 'admob', { id: liste[1].id, label: 'Firma' });
  liste = leseEintraege(konfiguration(konto), 'admob');
  assert.equal(liste[1].label, 'Firma');
  assert.equal(liste[1].ADMOB_PUBLISHER_ID, 'pub-2', 'unerwähnte Felder bleiben stehen');

  // Welche Quellen an einer Google-Verbindung hängen - für die Warnung beim Trennen.
  assert.deepEqual(nutztVerbindung(konfiguration(konto), 'gB'), ['AdMob']);

  // Leerer Wert löscht das Feld, null ebenso.
  await speichereEintrag(konto, 'admob', { id: liste[0].id, label: '' });
  assert.equal(leseEintraege(konfiguration(konto), 'admob')[0].label, undefined);

  await loescheEintrag(konto, 'admob', liste[0].id);
  assert.deepEqual(leseEintraege(konfiguration(konto), 'admob').map((e) => e.label), ['Firma']);
  await loescheEintrag(konto, 'admob', liste[1].id);
  assert.deepEqual(konfiguration(konto), { v: 2, quellen: {} });
});

test('RevenueCat-State: signiert, mit Nonce für den PKCE-Verifier', () => {
  const s = rcState('abc123', { native: true });
  assert.equal(rcVerify(s).u, 'abc123');
  assert.equal(rcVerify(s).native, true);
  // Ein Google-State darf hier nicht durchgehen und umgekehrt.
  assert.equal(rcVerify(makeState('abc123')), null);
  const { nonce, state } = teileState(`n123~${s}`);
  assert.equal(nonce, 'n123');
  assert.equal(state.u, 'abc123');
  assert.equal(teileState('ohne-tilde').state, null);
  assert.equal(teileState(`n123~${s}x`).state, null);
});

// ---- Speicher: Redis ---------------------------------------------------------
const speicher = await import('../store.js');

test('Redis-Speicher: schreiben, lesen, nach Präfix auflisten, löschen', async () => {
  const alt = { url: process.env.KV_REST_API_URL, tok: process.env.KV_REST_API_TOKEN, f: globalThis.fetch };
  process.env.KV_REST_API_URL = 'https://redis.example';
  process.env.KV_REST_API_TOKEN = 'geheim';

  // Ein winziges Redis im Speicher, damit der Test ohne Netz läuft.
  const daten = new Map();
  const befehle = [];
  globalThis.fetch = async (url, init) => {
    const [cmd, ...args] = JSON.parse(init.body);
    befehle.push(cmd);
    if (init.headers.authorization !== 'Bearer geheim') return new Response('nein', { status: 401 });
    let result = null;
    if (cmd === 'GET') result = daten.has(args[0]) ? daten.get(args[0]) : null;
    else if (cmd === 'SET') { daten.set(args[0], args[1]); result = 'OK'; }
    else if (cmd === 'DEL') { daten.delete(args[0]); result = 1; }
    else if (cmd === 'SCAN') {
      // In zwei Häppchen antworten, damit die Schleife über den Cursor mitgeprüft wird.
      const muster = args[2].replace(/\*$/, '');
      const treffer = [...daten.keys()].filter((k) => k.startsWith(muster));
      const cursor = args[0];
      result = cursor === '0' ? ['7', treffer.slice(0, 1)] : ['0', treffer.slice(1)];
    }
    return new Response(JSON.stringify({ result }), { status: 200, headers: { 'content-type': 'application/json' } });
  };

  try {
    assert.equal(speicher.useRedis(), true);
    assert.equal(speicher.speicherArt(), 'redis');

    await speicher.saveJSON('user:a1', { email: 'a@example.com' });
    await speicher.saveJSON('user:a2', { email: 'b@example.com' });
    await speicher.saveJSON('u:a1:history', { daily: {} });

    assert.deepEqual(await speicher.loadJSON('user:a1'), { email: 'a@example.com' });
    assert.equal(await speicher.loadJSON('gibtsnicht'), null);
    assert.deepEqual(await speicher.loadJSON('gibtsnicht', { leer: true }), { leer: true });

    // Nach Präfix: "u:a1:history" darf hier nicht auftauchen, obwohl es mit "u" beginnt.
    const konten = await speicher.listKeys('user:');
    assert.deepEqual(konten.sort(), ['user:a1', 'user:a2']);
    assert.ok(befehle.includes('SCAN'), 'listet über SCAN, nicht über KEYS');

    await speicher.deleteJSON('user:a2');
    assert.deepEqual((await speicher.listKeys('user:')).sort(), ['user:a1']);

    // Ein Fehler des Dienstes darf nicht stillschweigend zu "keine Daten" werden.
    process.env.KV_REST_API_TOKEN = 'falsch';
    await assert.rejects(() => speicher.loadJSON('user:a1'), /401/);
  } finally {
    globalThis.fetch = alt.f;
    if (alt.url === undefined) delete process.env.KV_REST_API_URL; else process.env.KV_REST_API_URL = alt.url;
    if (alt.tok === undefined) delete process.env.KV_REST_API_TOKEN; else process.env.KV_REST_API_TOKEN = alt.tok;
  }
  assert.equal(speicher.useRedis(), false, 'nach dem Test wieder der lokale Speicher');
});

// Ein Redis im Speicher mit NX/EX und MGET - damit laesst sich pruefen, dass zwei
// gleichzeitige Sammellaeufe einander nicht ueberschreiben.
function redisAttrappe(daten = new Map()) {
  const befehle = [];
  const fetchAlt = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    if (!String(url).startsWith('https://redis.example')) {
      // Die Wechselkurse holt der Sammellauf per Netz; hier ein fester Kurs.
      return new Response(JSON.stringify({ date: '2026-10-04', rates: { USD: 1.1 } }), {
        status: 200, headers: { 'content-type': 'application/json' },
      });
    }
    const [cmd, ...args] = JSON.parse(init.body);
    befehle.push([cmd, ...args].join(' '));
    let result = null;
    if (cmd === 'GET') result = daten.get(args[0]) ?? null;
    else if (cmd === 'MGET') result = args.map((k) => daten.get(k) ?? null);
    else if (cmd === 'DEL') { daten.delete(args[0]); result = 1; }
    else if (cmd === 'SET') {
      const nx = args.includes('NX');
      if (nx && daten.has(args[0])) result = null;
      else { daten.set(args[0], args[1]); result = 'OK'; }
    }
    return new Response(JSON.stringify({ result }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  return { daten, befehle, zurueck: () => { globalThis.fetch = fetchAlt; } };
}

test('Sperre: nur einer bekommt sie, und sie laesst sich wieder loesen', async () => {
  const alt = { url: process.env.KV_REST_API_URL, tok: process.env.KV_REST_API_TOKEN };
  process.env.KV_REST_API_URL = 'https://redis.example';
  process.env.KV_REST_API_TOKEN = 'geheim';
  const r = redisAttrappe();
  try {
    assert.equal(await speicher.sperreSetzen('u:u1:sperre', 120), true);
    assert.equal(await speicher.sperreSetzen('u:u1:sperre', 120), false, 'der zweite Lauf darf nicht schreiben');
    await speicher.sperreLoesen('u:u1:sperre');
    assert.equal(await speicher.sperreSetzen('u:u1:sperre', 120), true);
    // Ein Befehl fuer mehrere Schluessel - der Takt der offenen App haengt daran.
    r.daten.set('a', JSON.stringify({ n: 1 }));
    assert.deepEqual(await speicher.loadManyJSON(['a', 'fehlt']), [{ n: 1 }, null]);
    assert.ok(r.befehle.includes('MGET a fehlt'));
  } finally {
    r.zurueck();
    if (alt.url === undefined) delete process.env.KV_REST_API_URL; else process.env.KV_REST_API_URL = alt.url;
    if (alt.tok === undefined) delete process.env.KV_REST_API_TOKEN; else process.env.KV_REST_API_TOKEN = alt.tok;
  }
});

test('Zwei Sammellaeufe gleichzeitig: der zweite schreibt nicht, sondern meldet laeuft', async () => {
  const alt = { url: process.env.KV_REST_API_URL, tok: process.env.KV_REST_API_TOKEN };
  process.env.KV_REST_API_URL = 'https://redis.example';
  process.env.KV_REST_API_TOKEN = 'geheim';
  const r = redisAttrappe();
  const u = { id: 'u1', email: 'a@example.com', settings: {} };
  try {
    const { runCollect } = await import('../collect.js');

    // Ein Lauf ist schon unterwegs: Sperre liegt, der gespeicherte Stand bleibt stehen.
    r.daten.set('u:u1:sperre', '2026-10-04T08:17:00.000Z');
    r.daten.set('u:u1:latest', JSON.stringify({ collectedAt: '2026-10-04T08:17:00.000Z' }));
    r.daten.set('u:u1:history', JSON.stringify({ daily: { admob: { '2026-10-03': { EUR: 5 } } } }));
    const zweiter = await runCollect({ user: u, notify: false, nurLeicht: true });
    assert.equal(zweiter.laeuft, true);
    assert.equal(zweiter.summary, null);
    assert.equal(zweiter.latest.collectedAt, '2026-10-04T08:17:00.000Z');
    assert.ok(!r.befehle.some((b) => b.startsWith('SET u:u1:history')), 'der zweite Lauf darf den Verlauf nicht anfassen');

    // Ohne fremde Sperre laeuft er, und raeumt seine eigene hinterher weg.
    await speicher.deleteJSON('u:u1:sperre');
    r.befehle.length = 0;
    const erster = await runCollect({ user: u, notify: false, nurLeicht: true });
    assert.equal(erster.laeuft, undefined);
    assert.ok(erster.latest.collectedAt > '2026-10-04T08:17:00.000Z');
    assert.ok(r.befehle.some((b) => b.startsWith('SET u:u1:sperre') && b.includes('NX')));
    assert.ok(r.befehle.includes('DEL u:u1:sperre'), 'sonst blockiert ein Lauf alle folgenden bis zum Verfall');
    assert.equal(await speicher.loadJSON('u:u1:sperre'), null);
  } finally {
    r.zurueck();
    if (alt.url === undefined) delete process.env.KV_REST_API_URL; else process.env.KV_REST_API_URL = alt.url;
    if (alt.tok === undefined) delete process.env.KV_REST_API_TOKEN; else process.env.KV_REST_API_TOKEN = alt.tok;
  }
});

test('Meldung höchstens einmal am Tag', async () => {
  const { schonGemeldet } = await import('../collect.js');
  assert.equal(schonGemeldet(null, '2026-09-22'), false);
  assert.equal(schonGemeldet({ gemeldetAm: '2026-09-21' }, '2026-09-22'), false);
  assert.equal(schonGemeldet({ gemeldetAm: '2026-09-22' }, '2026-09-22'), true);
});

test('Seit Auszahlung: Guthaben plus was Google noch nicht gutgeschrieben hat', async () => {
  const { seitAuszahlung } = await import('../summary.js');
  const eurDaily = {
    admob: { '2026-08-30': 3, '2026-09-02': 2, '2026-09-20': 1 },
    adsense: { '2026-09-05': 0.5 },
  };
  // Mitte des Monats: August steckt schon im Guthaben, gezählt wird ab dem 1.
  const r = seitAuszahlung({ eurDaily, offen: 40, verlauf: [], today: '2026-09-23' });
  assert.deepEqual({ wert: r.wert, offen: r.offen, laufend: r.laufend, von: r.von }, { wert: 43.5, offen: 40, laufend: 3.5, von: '2026-09-01' });
  // Woher der laufende Teil kommt: Apps (AdMob) und Webseiten (AdSense) getrennt.
  assert.deepEqual(r.nach, { admob: 3, adsense: 0.5 });
  assert.equal(r.heute, 0);
  // Am 3. hat sich das Guthaben noch nicht bewegt: der August fehlt darin noch und zählt mit.
  assert.equal(seitAuszahlung({ eurDaily, offen: 40, verlauf: [['2026-08-31', 40], ['2026-09-03', 40]], today: '2026-09-03' }).von, '2026-08-01');
  // Hat Google am 2. gutgeschrieben, darf der August nicht doppelt zählen.
  assert.equal(seitAuszahlung({ eurDaily, offen: 45, verlauf: [['2026-08-31', 40], ['2026-09-02', 45]], today: '2026-09-03' }).von, '2026-09-01');
});

test('Seit Auszahlung gibt es nur mit AdSense-Guthaben', () => {
  const h = emptyHistory();
  mergeSource(h, 'admob', { daily: [{ date: '2026-09-20', amount: 2, currency: 'EUR' }] }, '2026-09-23');
  assert.equal(buildSummary(h, FX, null, new Date('2026-09-23T12:00:00Z')).googleSeitAuszahlung, null);
  h.sources.adsense = { status: 'ok' };
  mergeSource(h, 'adsense', { daily: [], balance: { amount: 10, currency: 'EUR' } }, '2026-09-23');
  assert.equal(buildSummary(h, FX, null, new Date('2026-09-23T12:00:00Z')).googleSeitAuszahlung.wert, 12);
});

test('App-Aufschlüsselung: Untertitel zählt nicht, jede Plattform eine Zeile', async () => {
  const { appKey } = await import('../summary.js');
  assert.equal(appKey('Swaply: Swap Your Habits'), appKey('Swaply'));
  assert.equal(appKey('Mahjong Royale – Tile Match'), appKey('Mahjong Royale'));
  // Ohne Haupttitel vor dem Doppelpunkt bleibt der ganze Name der Schlüssel.
  assert.equal(appKey(': nur Untertitel'), 'nuruntertitel');
  // Bindestriche im Namen selbst trennen nichts ab.
  assert.equal(appKey('Doppel-Deutsch'), 'doppeldeutsch');

  const h = emptyHistory();
  // Nur Quellen mit Tageswerten zählen in die Summe und damit in die App-Liste.
  mergeSource(h, 'admob', { daily: [{ date: '2026-09-01', amount: 4, currency: 'EUR' }] }, '2026-09-02');
  mergeApps(h, 'admob', { apps: [
    { id: 'ca~1', name: 'Swaply: Swap Your Habits', date: '2026-09-01', amount: 3, currency: 'EUR', platform: 'ios', storeId: '1' },
    { id: 'ca~2', name: 'Swaply', date: '2026-09-01', amount: 1, currency: 'EUR', platform: 'android', storeId: 'app.swaply' },
  ] }, '2026-09-02');
  const s = buildSummary(h, FX, null, new Date('2026-09-02T12:00:00Z'));
  // Je Plattform eine Zeile, beide gehören zur selben App.
  assert.deepEqual(s.apps.map((a) => [a.name, a.d30]), [['Swaply: Swap Your Habits (iOS)', 3], ['Swaply (Android)', 1]]);
  assert.equal(s.apps[0].app, s.apps[1].app);
  assert.deepEqual(s.apps.map((a) => a.plattform), ['ios', 'android']);
});

test('Verlauf je App: Tagesreihe enthält jede App mit Werten, gleiche Tage wie series', () => {
  const h = emptyHistory();
  mergeSource(h, 'admob', { daily: [{ date: '2026-09-01', amount: 4, currency: 'EUR' }] }, '2026-09-02');
  mergeApps(h, 'admob', { apps: [
    { id: 'ca~1', name: 'Mahjong Royale', date: '2026-09-01', amount: 3, currency: 'EUR', platform: 'ios' },
    { id: 'ca~2', name: 'Anigosha', date: '2026-09-01', amount: 1, currency: 'EUR', platform: 'android' },
    { id: 'ca~3', name: 'Leer', date: '2026-09-01', amount: 0, currency: 'EUR' },
  ] }, '2026-09-02');
  const s = buildSummary(h, FX, null, new Date('2026-09-02T12:00:00Z'));
  assert.equal(s.appSeries.length, s.series.length);
  assert.equal(s.appSeries.at(-1).date, s.series.at(-1).date);
  const tag = s.appSeries.find((r) => r.date === '2026-09-01');
  assert.deepEqual(tag, { date: '2026-09-01', 'mahjongroyale:ios': 3, 'anigosha:android': 1 });
});

test('Seit Auszahlung: davon heute und Auszahlungsgrenze nur in Kontowährung', async () => {
  const { seitAuszahlung } = await import('../summary.js');
  const eurDaily = { admob: { '2026-09-20': 1, '2026-09-23': 0.4 }, adsense: { '2026-09-23': 0.1 } };
  const r = seitAuszahlung({ eurDaily, offen: 10, verlauf: [], today: '2026-09-23', waehrung: 'EUR', base: 'EUR' });
  assert.equal(r.heute, 0.5);
  assert.equal(r.schwelle, 70);
  // Konto in USD, Anzeige in EUR: eine umgerechnete Grenze wäre nicht die, die Google anwendet.
  assert.equal(seitAuszahlung({ eurDaily, offen: 10, verlauf: [], today: '2026-09-23', waehrung: 'USD', base: 'EUR' }).schwelle, null);
});

test('Herkunft des Guthabens: rückwärts durch die gebuchten Monate', async () => {
  const { herkunftGuthaben } = await import('../summary.js');
  const eurDaily = {
    admob: { '2026-07-10': 10, '2026-08-05': 6, '2026-09-02': 99 },
    adsense: { '2026-08-06': 2 },
  };
  // August (8 €) ganz, Juli zur Hälfte (5 von 10) - September ist noch nicht gebucht.
  assert.deepEqual(herkunftGuthaben({ eurDaily, offen: 13, bis: '2026-08' }), { admob: 11, adsense: 2, unbekannt: 0 });
  // Mehr Guthaben als aufgezeichnet: der Rest bleibt unbekannt statt geraten.
  assert.deepEqual(herkunftGuthaben({ eurDaily, offen: 25, bis: '2026-08' }), { admob: 16, adsense: 2, unbekannt: 7 });
  assert.deepEqual(herkunftGuthaben({ eurDaily, offen: 0, bis: '2026-08' }), { admob: 0, adsense: 0, unbekannt: 0 });
  // Ganz ohne Aufzeichnung ist alles unbekannt.
  assert.deepEqual(herkunftGuthaben({ eurDaily: {}, offen: 5, bis: '2026-08' }), { admob: 0, adsense: 0, unbekannt: 5 });
});

test('AdMob-Impressionen: neuer Abruf ersetzt, alte werden gekürzt, Summary reicht sie durch', () => {
  const h = emptyHistory();
  mergeApps(h, 'admob', { apps: [{ id: 'ca~11', name: 'Swaply', date: '2026-09-01', amount: 2, currency: 'EUR', impressions: 1000, clicks: 10 }] }, '2026-09-02');
  mergeApps(h, 'admob', { apps: [{ id: 'ca~11', name: 'Swaply', date: '2026-09-01', amount: 3, currency: 'EUR', impressions: 1500, clicks: 12 }] }, '2026-09-03');
  assert.deepEqual(h.apps.admob['ca~11'].kz['2026-09-01'], [1500, 12]);
  // Ohne Impressionen (alter Bericht) bleibt kz unangetastet.
  mergeApps(h, 'admob', { apps: [{ id: 'ca~11', name: 'Swaply', date: '2026-09-02', amount: 1, currency: 'EUR' }] }, '2026-09-03');
  assert.equal(h.apps.admob['ca~11'].kz['2026-09-02'], undefined);
  mergeSource(h, 'admob', { daily: [{ date: '2026-09-01', amount: 3, currency: 'EUR' }] }, '2026-09-03');
  const s = buildSummary(h, FX, null, new Date('2026-09-03T12:00:00Z'));
  assert.deepEqual(s.apps[0].kz, { '2026-09-01': [1500, 12] });
  assert.deepEqual(s.bySource.admob.tage, { '2026-09-01': 3 });
  assert.equal(s.monthly.length, 24);
  h.apps.admob['ca~11'].kz['2020-01-01'] = [1, 0];
  pruneHistory(h, new Date('2026-09-03T12:00:00Z'));
  assert.equal(h.apps.admob['ca~11'].kz['2020-01-01'], undefined);
});

test('Fertige Zusammenfassung: Kopf trennt sicher, gilt nur für denselben Lauf, Tag und dieselbe Währung', async () => {
  const z = await import('../zusammenfassung.js');
  const summary = { collectedAt: '2026-12-07T10:00:00.000Z', todayDate: '2026-12-07', baseCurrency: 'EUR', text: 'mit\nUmbruch' };
  const { kopf, text } = z.zerlege(z.verpacke(summary));
  assert.deepEqual(JSON.parse(text), summary);
  const latest = { collectedAt: '2026-12-07T10:00:00.000Z' };
  assert.equal(z.passt(kopf, { latest, heute: '2026-12-07', base: 'EUR' }), true);
  assert.equal(z.passt(kopf, { latest: { collectedAt: '2026-12-07T11:00:00.000Z' }, heute: '2026-12-07', base: 'EUR' }), false);
  assert.equal(z.passt(kopf, { latest, heute: '2026-12-08', base: 'EUR' }), false);
  assert.equal(z.passt(kopf, { latest, heute: '2026-12-07', base: 'USD' }), false);
  assert.equal(z.passt({ ...kopf, form: z.FORM + 1 }, { latest, heute: '2026-12-07', base: 'EUR' }), false);
  assert.equal(z.zerlege('kein Kopf'), null);
  assert.equal(z.zerlege(null), null);
});

test('/api/state reicht die vom Sammellauf gerechnete Zusammenfassung weiter, ohne den Verlauf zu lesen', async () => {
  const alt = { url: process.env.KV_REST_API_URL, tok: process.env.KV_REST_API_TOKEN };
  process.env.KV_REST_API_URL = 'https://redis.example';
  process.env.KV_REST_API_TOKEN = 'geheim';
  const r = redisAttrappe();
  const u = { id: 'u7', email: 'z@example.com', pwv: 1, settings: {} };
  try {
    const { runCollect } = await import('../collect.js');
    const { default: state } = await import('../handlers/state.js');
    const { neuesRes } = await import('../../worker/index.js');
    r.daten.set('user:u7', JSON.stringify(u));
    r.daten.set('u:u7:history', JSON.stringify({ daily: { admob: { [new Date().toISOString().slice(0, 10)]: { EUR: 5 } } } }));
    await runCollect({ user: u, notify: false, nurLeicht: true });
    assert.ok(r.daten.has('u:u7:zusammenfassung'), 'der Sammellauf legt sie ab');

    const frage = async () => {
      const res = neuesRes();
      await state({ method: 'GET', headers: { cookie: `${COOKIE}=${makeToken(u)}` }, query: {} }, res);
      return res;
    };
    r.befehle.length = 0;
    const a = await frage();
    assert.equal(a.statusCode, 200);
    assert.match(a.headers.get('content-type'), /application\/json/);
    assert.equal(JSON.parse(a.body).bySource.admob.today, 5);
    assert.ok(!r.befehle.some((b) => b.includes('u:u7:history')), 'der schnelle Weg liest den Verlauf nicht');

    // Ein neuerer Lauf (etwa von einem anderen Gerät) macht sie ungültig: neu rechnen und ablegen.
    r.daten.set('u:u7:latest', JSON.stringify({ collectedAt: '2099-01-01T00:00:00.000Z' }));
    r.befehle.length = 0;
    const b = await frage();
    assert.equal(JSON.parse(b.body).collectedAt, '2099-01-01T00:00:00.000Z');
    assert.ok(r.befehle.includes('GET u:u7:history'));
    assert.ok(r.befehle.some((x) => x.startsWith('SET u:u7:zusammenfassung')));
    r.befehle.length = 0;
    await frage();
    assert.ok(!r.befehle.some((x) => x.includes('u:u7:history')), 'danach wieder der schnelle Weg');
  } finally {
    r.zurueck();
    if (alt.url === undefined) delete process.env.KV_REST_API_URL; else process.env.KV_REST_API_URL = alt.url;
    if (alt.tok === undefined) delete process.env.KV_REST_API_TOKEN; else process.env.KV_REST_API_TOKEN = alt.tok;
  }
});

test('Finanzbericht löst vorläufige Tage ab, ohne Reste und ohne fremde Monate anzufassen', () => {
  const h = emptyHistory();
  const alt = [{ id: 'com.x', name: 'X', date: '2026-08-31', amount: 5, currency: 'USD' }, { id: 'com.x', name: 'X', date: '2026-09-01', amount: 2, currency: 'USD' }];
  mergeSource(h, 'play', { daily: alt }, '2026-09-02');
  mergeApps(h, 'play', { apps: alt }, '2026-09-02');
  leereMonate(h, 'play', ['2026-08']);
  mergeSource(h, 'play', { daily: [{ date: '2026-08-30', amount: 4, currency: 'EUR' }] }, '2026-09-05');
  assert.deepEqual(h.daily.play, { '2026-09-01': { USD: 2 }, '2026-08-30': { EUR: 4 } });
  assert.deepEqual(h.apps.play['com.x'].daily, { '2026-09-01': { USD: 2 } });
  // Zwei Konten: geleert wird nur, was beide gelesen haben, und nichts, wenn eines fehlt.
  assert.deepEqual(vereine([{ ersetzt: ['2026-08', '2026-09'] }, { ersetzt: ['2026-08'] }]).ersetzt, ['2026-08']);
  assert.deepEqual(vereine([{ ersetzt: ['2026-08'] }], ['Konto 2: weg']).ersetzt, []);
});
