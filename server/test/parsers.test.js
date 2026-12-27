import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { parseDelimited, toObjects, parseNumber } from '../csv.js';
import { unzip } from '../zip.js';
import { parseEarningsCsv, parseSalesCsv, parseDate, fetchData as playFetch } from '../sources/playEarnings.js';
import { sumSales, sumFinance, makeJwt, salesByApp, reportUrl, appleFehler, zusammenfassen } from '../sources/appstore.js';
import { parseReport, storeInfoAusApps, zuStore } from '../sources/admob.js';
import { ausITunes, ausPlaySeite, findeIcon } from '../icons.js';
import { parse as parseAdsense, parseSeiten } from '../sources/adsense.js';
import { chartToDaily, mergeProjects, fetchData, projektId } from '../sources/revenuecat.js';

const fx = (f) => fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', f), 'utf8');

test('CSV mit Anführungszeichen und Kommas', () => {
  const rows = parseDelimited('a,b\n"x, y","sagt ""hi"""\n');
  assert.deepEqual(rows, [['a', 'b'], ['x, y', 'sagt "hi"']]);
  assert.deepEqual(toObjects(rows), [{ a: 'x, y', b: 'sagt "hi"' }]);
});

test('Zahlen in verschiedenen Formaten', () => {
  assert.equal(parseNumber('1,234.56'), 1234.56);
  assert.equal(parseNumber('1.234,56'), 1234.56);
  assert.equal(parseNumber('-12,3'), -12.3);
  assert.equal(parseNumber('€1,234.50'), 1234.5);
  assert.equal(parseNumber('4.99'), 4.99);
  assert.ok(Number.isNaN(parseNumber('')));
});

test('Play-Earnings: Tagessummen und Monatsauszahlung', () => {
  const r = parseEarningsCsv(fx('play_earnings.csv'));
  assert.equal(r.currency, 'EUR');
  assert.equal(r.total, 7.69);
  assert.deepEqual(r.daily, [
    { date: '2026-07-01', amount: 3.44, currency: 'EUR' },
    { date: '2026-07-02', amount: 4.25, currency: 'EUR' },
  ]);
  assert.equal(parseDate('Sep 3, 2026'), '2026-09-03');
  assert.equal(parseDate('2026-09-03'), '2026-09-03');
  assert.equal(parseDate('Quatsch'), null);
});

test('Play: fehlender Bucket ist kein Fehler, sondern "noch nichts da"', async () => {
  const cfg = { PLAY_GCS_BUCKET: 'pubsite_prod_rev_0000000000000000000' };
  const holeToken = async () => 'test-token';
  const vierNullVier = async () => {
    throw new Error('GET https://storage.googleapis.com/storage/v1/b/pubsite_prod_rev_0/o -> 404: {"error":{"code":404}}');
  };
  const r = await playFetch({ eintrag: cfg, holeToken, fetchJSON: vierNullVier });
  assert.deepEqual(r.daily, []);
  assert.deepEqual(r.payouts, []);
  // Der Hinweis nennt beide möglichen Ursachen und den geprüften Bucket-Namen.
  assert.match(r.note, /gibt es nicht/);
  assert.match(r.note, /pubsite_prod_rev_0000000000000000000/);
  assert.match(r.note, /PLAY_GCS_BUCKET/);

  // Ein leerer, aber vorhandener Bucket ist dagegen eindeutig: nur noch kein Bericht.
  const leer = await playFetch({ eintrag: cfg, holeToken, fetchJSON: async () => ({ items: [] }) });
  assert.match(leer.note, /Noch kein Earnings-Bericht im Bucket/);

  // Alles andere bleibt ein echter Fehler - eine fehlende Berechtigung darf nicht durchrutschen.
  await assert.rejects(() => playFetch({ eintrag: cfg, holeToken, fetchJSON: async () => { throw new Error('GET … -> 403: kein Zugriff'); } }), /403/);
});

// Unkomprimiertes ZIP mit einer Datei - genug für den Leser in zip.js.
const zipMit = (inhalt) => {
  const name = Buffer.from('bericht.csv');
  const lokal = Buffer.alloc(30); lokal.writeUInt32LE(0x04034b50, 0); lokal.writeUInt16LE(name.length, 26);
  const zentral = Buffer.alloc(46); zentral.writeUInt32LE(0x02014b50, 0); zentral.writeUInt32LE(inhalt.length, 20); zentral.writeUInt16LE(name.length, 28);
  const ende = Buffer.alloc(22); ende.writeUInt32LE(0x06054b50, 0); ende.writeUInt16LE(1, 10); ende.writeUInt32LE(30 + name.length + inhalt.length, 16);
  return Buffer.concat([lokal, name, inhalt, zentral, name, ende]);
};
const SALES = `Order Number,Order Charged Date,Order Charged Timestamp,Financial Status,Device Model,Product Title,Package ID,Product Type,SKU ID,Currency of Sale,Item Price,Taxes Collected,Charged Amount
GPA.1234-0002,2026-08-01,1,Charged,x,Pro Abo,com.example.app,subscription,pro,USD,5.49,0.00,5.49
GPA.9-1,2026-08-02,1,Charged,x,Pro Abo,com.example.app,subscription,pro,EUR,"1,004.19",0.80,"1,004.99"
GPA.9-2,2026-08-02,1,Charged,x,Pro Abo,com.example.app,subscription,pro,USD,5.00,0.00,5.00
GPA.9-2,2026-08-03,1,Refund,x,Pro Abo,com.example.app,subscription,pro,USD,5.00,0.00,5.00
`;

test('Play-Verkäufe: ohne Steuer, je Währung, Erstattungen abgezogen', () => {
  const r = parseSalesCsv(SALES);
  assert.deepEqual(r.daily, [
    { date: '2026-08-01', amount: 5.49, currency: 'USD' },
    { date: '2026-08-02', amount: 1004.19, currency: 'EUR' },
    { date: '2026-08-02', amount: 5, currency: 'USD' },
    { date: '2026-08-03', amount: -5, currency: 'USD' },
  ]);
  assert.equal(r.apps[0].storeId, 'com.example.app');
  assert.deepEqual(parseSalesCsv(SALES.replaceAll(',5.00,0.00,5.00\n', ',-5.00,0.00,-5.00\n').replace('Charged,x,Pro Abo,com.example.app,subscription,pro,USD,-5.00', 'Charged,x,Pro Abo,com.example.app,subscription,pro,USD,5.00')).daily, r.daily);
});

test('Play: abgerechnete Monate aus dem Finanzbericht, der laufende aus den Verkäufen', async () => {
  const dateien = { 'earnings/earnings_202607-1.zip': Buffer.from(fx('play_earnings.csv')),
    'sales/salesreport_202607.zip': Buffer.from(SALES.replaceAll('2026-08', '2026-07')),
    'sales/salesreport_202608.zip': Buffer.from('\ufeff' + SALES, 'utf16le') };
  const opt = { eintrag: { PLAY_GCS_BUCKET: 'b' }, holeToken: async () => 't', now: new Date('2026-08-10T00:00:00Z'),
    fetchJSON: async (u) => ({ items: Object.keys(dateien).filter((n) => n.startsWith(new URL(u).searchParams.get('prefix'))).map((name) => ({ name, updated: '2026-08-09' })) }),
    fetchBuffer: async (u) => zipMit(dateien[decodeURIComponent(new URL(u).pathname.split('/o/')[1])]) };
  const r = await playFetch(opt);
  // Juli nur aus dem Finanzbericht; die dort schon gebuchte Bestellung 0002 zählt im August nicht noch einmal.
  assert.deepEqual(r.daily.map((d) => `${d.date} ${d.amount} ${d.currency}`), ['2026-07-01 3.44 EUR', '2026-07-02 4.25 EUR', '2026-08-02 1004.19 EUR', '2026-08-02 5 USD', '2026-08-03 -5 USD']);
  assert.deepEqual(r.payouts.map((p) => [p.month, p.amount]), [['2026-07', 7.69]]);
  assert.deepEqual([...r.ersetzt].sort(), ['2026-06', '2026-07', '2026-08']);
  assert.match(r.note, /Vorläufig \(2026-08\)/);

  // Ohne Verkaufsbericht bleiben die Auszahlungen, und der laufende Monat wird nicht geleert.
  const ohne = await playFetch({ ...opt, fetchJSON: async (u) => { if (u.includes('prefix=sales')) throw new Error('-> 403: nein'); return opt.fetchJSON(u); } });
  assert.equal(ohne.payouts.length, 1);
  assert.deepEqual(ohne.ersetzt, ['2026-07']);
  assert.match(ohne.note, /Verkaufsbericht nicht abrufbar/);
});

test('ZIP entpacken (Store und Deflate)', () => {
  // ZIP von Hand bauen: eine Datei, Deflate
  const name = Buffer.from('earnings.csv');
  const content = Buffer.from(fx('play_earnings.csv'));
  const comp = zlib.deflateRawSync(content);
  const crc = 0; // wird vom Leser nicht geprüft
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0, 6); local.writeUInt16LE(8, 8);
  local.writeUInt32LE(crc, 14); local.writeUInt32LE(comp.length, 18); local.writeUInt32LE(content.length, 22);
  local.writeUInt16LE(name.length, 26); local.writeUInt16LE(0, 28);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(8, 10); central.writeUInt32LE(comp.length, 20); central.writeUInt32LE(content.length, 24);
  central.writeUInt16LE(name.length, 28); central.writeUInt32LE(0, 42);
  const cdOffset = local.length + name.length + comp.length;
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(1, 8); eocd.writeUInt16LE(1, 10);
  eocd.writeUInt32LE(central.length + name.length, 12); eocd.writeUInt32LE(cdOffset, 16);
  const zip = Buffer.concat([local, name, comp, central, name, eocd]);
  const files = unzip(zip);
  assert.equal(files.length, 1);
  assert.equal(files[0].name, 'earnings.csv');
  assert.equal(files[0].data.toString(), content.toString());
});

test('Apple Sales: Units × Proceeds je Währung', () => {
  assert.deepEqual(sumSales(fx('apple_sales.tsv')), { USD: 8.97, EUR: 7 });
});

test('Apple Finance: Extended Partner Share je Währung inkl. Retouren', () => {
  assert.deepEqual(sumFinance(fx('apple_finance.tsv')), { USD: 29.9, EUR: 10.5 });
});

test('Apple JWT ist ES256 mit passenden Claims', async () => {
  const { generateKeyPairSync, verify } = await import('node:crypto');
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const pem = privateKey.export({ type: 'pkcs8', format: 'pem' });
  const jwt = makeJwt({ kid: 'KEY1', iss: 'ISS1', key: pem, now: 1000 });
  const [h, p, s] = jwt.split('.');
  assert.deepEqual(JSON.parse(Buffer.from(h, 'base64url')), { alg: 'ES256', kid: 'KEY1', typ: 'JWT' });
  const payload = JSON.parse(Buffer.from(p, 'base64url'));
  assert.equal(payload.aud, 'appstoreconnect-v1');
  assert.equal(payload.exp - payload.iat, 900);
  assert.ok(verify('sha256', Buffer.from(`${h}.${p}`), { key: publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(s, 'base64url')));
});

test('AdMob-Bericht: Micros -> Betrag, Datum normalisiert', () => {
  const r = parseReport([
    { header: { localizationSettings: { currencyCode: 'USD' } } },
    { row: { dimensionValues: { DATE: { value: '20260901' } }, metricValues: { ESTIMATED_EARNINGS: { microsValue: '6500000' } } } },
    { footer: { matchingRowCount: 1 } },
  ]);
  assert.equal(r.currency, 'USD');
  assert.deepEqual(r.daily, [{ date: '2026-09-01', amount: 6.5, currency: 'USD' }]);
});

test('AdMob-Bericht: Aufschlüsselung nach Apps', () => {
  const r = parseReport([
    { header: { localizationSettings: { currencyCode: 'USD' } } },
    { row: { dimensionValues: { DATE: { value: '20260901' }, APP: { value: 'ca-app-pub-1~11', displayLabel: 'Swaply' } }, metricValues: { ESTIMATED_EARNINGS: { microsValue: '4000000' } } } },
    { row: { dimensionValues: { DATE: { value: '20260901' }, APP: { value: 'ca-app-pub-1~22', displayLabel: 'Mahjong Royale' } }, metricValues: { ESTIMATED_EARNINGS: { microsValue: '2500000' } } } },
    { footer: { matchingRowCount: 2 } },
  ]);
  // Tagessumme entsteht aus den App-Zeilen
  assert.deepEqual(r.daily, [{ date: '2026-09-01', amount: 6.5, currency: 'USD' }]);
  assert.deepEqual(r.apps, [
    { id: 'ca-app-pub-1~11', name: 'Swaply', date: '2026-09-01', amount: 4, currency: 'USD' },
    { id: 'ca-app-pub-1~22', name: 'Mahjong Royale', date: '2026-09-01', amount: 2.5, currency: 'USD' },
  ]);
});

test('Apple-Sales: Erlöse je App', () => {
  const apps = salesByApp(fx('apple_sales.tsv'));
  assert.ok(apps.length >= 1);
  const usd = apps.find((a) => a.currency === 'USD');
  assert.equal(usd.name, 'App');
  assert.equal(usd.id, '123');
  assert.equal(usd.amount, 8.97); // 3 x 2.99
});

test('Play-Earnings: Aufschlüsselung nach App', () => {
  const r = parseEarningsCsv(fx('play_earnings.csv'));
  assert.ok(r.apps.length >= 1);
  const a = r.apps.find((x) => x.id === 'com.example.app');
  assert.equal(a.name, 'Pro Abo');
  assert.equal(a.currency, 'EUR');
  assert.ok(a.amount > 0);
});

test('Apple-Berichtsadresse: der Pfad gehört nicht in die Abfrage', () => {
  const url = reportUrl('salesReports', { 'filter[reportType]': 'SALES', 'filter[vendorNumber]': '94467826' });
  assert.equal(url.split('?')[0], 'https://api.appstoreconnect.apple.com/v1/salesReports');
  // Genau die übergebenen Filter, kein zusätzlicher Parameter – Apple antwortet sonst mit 400.
  assert.deepEqual([...new URL(url).searchParams.keys()].sort(), ['filter[reportType]', 'filter[vendorNumber]']);
});

test('Apple-Fehler: die Begründung statt der Fehler-ID', () => {
  const e = Object.assign(new Error('GET https://api.appstoreconnect.apple.com/v1/salesReports -> 400: {"errors"…'), {
    status: 400,
    body: JSON.stringify({ errors: [{ id: '8ee', status: '400', code: 'PARAMETER_ERROR.INVALID', title: 'A parameter has an invalid value', detail: "The parameter '_path' is not permitted" }] }),
  });
  assert.equal(appleFehler(e), "PARAMETER_ERROR.INVALID: The parameter '_path' is not permitted");
  // Ohne verwertbaren Rumpf bleibt die rohe Meldung übrig.
  assert.match(appleFehler(new Error('Netz weg')), /Netz weg/);
});

test('Gleiche Fehler werden gezählt statt wiederholt', () => {
  assert.equal(zusammenfassen(['A', 'A', 'A', 'B']), '3× A | B');
  assert.equal(zusammenfassen(['A']), 'A');
});

test('AdMob-App-Liste: Store-Kennung und Plattform je App', () => {
  const m = storeInfoAusApps({ apps: [
    { appId: 'ca-app-pub-1~11', platform: 'ANDROID', linkedAppInfo: { appStoreId: 'com.beispiel.mahjong' } },
    { appId: 'ca-app-pub-1~22', platform: 'IOS', linkedAppInfo: { appStoreId: '1234567890' } },
    { appId: 'ca-app-pub-1~33', platform: 'ANDROID' }, // nicht mit dem Store verknüpft
  ] });
  assert.deepEqual(m['ca-app-pub-1~11'], { storeId: 'com.beispiel.mahjong', platform: 'android' });
  assert.deepEqual(m['ca-app-pub-1~22'], { storeId: '1234567890', platform: 'ios' });
  // Ohne Store-Verknüpfung bleibt wenigstens die Plattform, für die iOS/Android-Aufteilung.
  assert.deepEqual(m['ca-app-pub-1~33'], { platform: 'android' });
  assert.equal(storeInfoAusApps({ apps: [{ appId: 'ca-app-pub-1~44' }] })['ca-app-pub-1~44'], undefined);
  assert.deepEqual(storeInfoAusApps({}), {});

  // Nachschlagen: volle Schreibweise, und ersatzweise nur der Teil nach der Tilde -
  // falls Bericht und App-Liste die App unterschiedlich benennen.
  assert.deepEqual(zuStore(m, 'ca-app-pub-1~22'), { storeId: '1234567890', platform: 'ios' });
  assert.deepEqual(zuStore(m, '22'), { storeId: '1234567890', platform: 'ios' });
  assert.deepEqual(zuStore(m, 'ca-app-pub-9~99'), {});
  assert.deepEqual(zuStore({}, 'ca-app-pub-1~22'), {});
});

test('AdMob-Bericht: Store-Kennung landet an der App-Zeile', () => {
  const store = storeInfoAusApps({ apps: [
    { appId: 'ca-app-pub-1~11', platform: 'IOS', linkedAppInfo: { appStoreId: '1234567890' } },
  ] });
  const r = parseReport([
    { header: { localizationSettings: { currencyCode: 'USD' } } },
    { row: { dimensionValues: { DATE: { value: '20260901' }, APP: { value: 'ca-app-pub-1~11', displayLabel: 'Swaply' } }, metricValues: { ESTIMATED_EARNINGS: { microsValue: '4000000' } } } },
    { row: { dimensionValues: { DATE: { value: '20260901' }, APP: { value: 'ca-app-pub-1~99', displayLabel: 'Ohne Store' } }, metricValues: { ESTIMATED_EARNINGS: { microsValue: '1000000' } } } },
  ], store);
  assert.deepEqual(r.apps[0], { id: 'ca-app-pub-1~11', name: 'Swaply', date: '2026-09-01', amount: 4, currency: 'USD', storeId: '1234567890', platform: 'ios' });
  // Ohne Zuordnung bleibt die Zeile unverändert gültig, nur ohne Store-Kennung.
  assert.deepEqual(r.apps[1], { id: 'ca-app-pub-1~99', name: 'Ohne Store', date: '2026-09-01', amount: 1, currency: 'USD' });
});

test('Icons: Apple-Antwort und Play-Seite lesen', async () => {
  assert.equal(ausITunes({ resultCount: 1, results: [{ artworkUrl100: 'https://klein.png', artworkUrl512: 'https://gross.png' }] }), 'https://gross.png');
  assert.equal(ausITunes({ resultCount: 0, results: [] }), null);
  assert.equal(ausPlaySeite('<head><meta property="og:image" content="https://play-lh.example/icon=s0"></head>'), 'https://play-lh.example/icon=s0');
  assert.equal(ausPlaySeite('<head>nichts</head>'), null);

  // findeIcon reicht die passende Quelle durch und wirft nie.
  assert.equal(await findeIcon({ platform: 'ios', storeId: '1' }, { fetchJSON: async () => ({ results: [{ artworkUrl512: 'https://a.png' }] }) }), 'https://a.png');
  assert.equal(await findeIcon({ platform: 'android', storeId: 'com.x' }, { fetchText: async () => '<meta property="og:image" content="https://b.png">' }), 'https://b.png');
  assert.equal(await findeIcon({ platform: 'ios', storeId: '1' }, { fetchJSON: async () => { throw new Error('Store weg'); } }), null);
  assert.equal(await findeIcon({ platform: 'web', storeId: '1' }), null);
  assert.equal(await findeIcon({}), null);
});

test('AdSense: Tageswerte und offenes Guthaben', () => {
  const r = parseAdsense(
    { headers: [{ name: 'DATE' }, { name: 'ESTIMATED_EARNINGS', currencyCode: 'EUR' }], rows: [{ cells: [{ value: '2026-09-01' }, { value: '1.25' }] }] },
    { payments: [{ name: 'accounts/pub-1/payments/unpaid', amount: '€12.34' }, { name: 'accounts/pub-1/payments/2026-08-21', amount: '€100.00' }] }
  );
  assert.deepEqual(r.daily, [{ date: '2026-09-01', amount: 1.25, currency: 'EUR' }]);
  assert.deepEqual(r.balance, { amount: 12.34, currency: 'EUR', label: 'Offenes AdSense-Guthaben' });
});

test('AdSense: Einnahmen je Website wie Apps, leere Domains und Nullen fallen weg', () => {
  const r = parseSeiten({
    headers: [{ name: 'DATE' }, { name: 'DOMAIN_NAME' }, { name: 'ESTIMATED_EARNINGS', currencyCode: 'EUR' }],
    rows: [
      { cells: [{ value: '2026-12-18' }, { value: 'Beispiel.at' }, { value: '0.01' }] },
      { cells: [{ value: '2026-12-18' }, { value: '' }, { value: '0.02' }] },
      { cells: [{ value: '2026-12-17' }, { value: 'andere.de' }, { value: '0' }] },
    ],
  });
  assert.deepEqual(r, [{ id: 'web:beispiel.at', name: 'beispiel.at', platform: 'web', date: '2026-12-18', amount: 0.01, currency: 'EUR' }]);
  // Scheitert der Bericht, fehlt nur die Aufschlüsselung.
  assert.deepEqual(parseSeiten(null), []);
});

test('RevenueCat-Chart defensiv lesen', () => {
  assert.deepEqual(chartToDaily({ values: [{ date: '2026-09-01', value: 3 }, { date: 'kaputt', value: 1 }] }, 'EUR'), [{ date: '2026-09-01', amount: 3, currency: 'EUR' }]);
  assert.deepEqual(chartToDaily({ series: [{ values: [{ x: 1788220800, y: 2.5 }] }] }, 'EUR'), [{ date: '2026-09-01', amount: 2.5, currency: 'EUR' }]);
  assert.deepEqual(chartToDaily({}, 'EUR'), []);
});

test('Alte flache Konfiguration wird zu Einträgen je Quelle', async () => {
  process.env.TOKEN_ENC_KEY ||= 'test-enc-key-mindestens-16-zeichen';
  const { konfiguration, eintraege } = await import('../quellen.js');
  const { setConfig } = await import('../users.js');
  // So sah die Konfiguration vor der Mehrfach-Unterstützung aus: ein Wert je Name,
  // RevenueCat mit nummerierten Paaren.
  const konto = { id: 'u1', config: null };
  await setConfig(konto, {
    REVENUECAT_API_KEY: 'k1', REVENUECAT_PROJECT_ID: 'p1', REVENUECAT_LABEL: 'App A',
    REVENUECAT_API_KEY_2: 'k2', REVENUECAT_PROJECT_ID_2: 'p2',
    REVENUECAT_API_KEY_3: 'k3', // Projekt-ID fehlt -> unvollständig, fällt weg
    ADMOB_PUBLISHER_ID: 'pub-1', WISE_API_TOKEN: 't', WISE_PROFILE_ID: '4711',
    ASC_KEY_ID: 'k', // allein zu wenig für den App Store
  });

  const migriert = konfiguration(konto);
  assert.equal(migriert.v, 2);
  const rc = eintraege(migriert, 'revenuecat');
  assert.deepEqual(rc.map((e) => e.REVENUECAT_PROJECT_ID), ['p1', 'p2']);
  assert.equal(rc[0].label, 'App A');
  assert.equal(eintraege(migriert, 'admob')[0].ADMOB_PUBLISHER_ID, 'pub-1');
  assert.equal(eintraege(migriert, 'wise')[0].WISE_PROFILE_ID, '4711');
  assert.equal(eintraege(migriert, 'appstore').length, 0); // unvollständig, gar nicht erst übernommen
  assert.ok(rc.every((e) => e.id), 'jeder Eintrag braucht eine eigene ID');

  // Ein leeres Konto ergibt eine leere Konfiguration, keine Fehlermeldung.
  assert.deepEqual(konfiguration({ config: null }), { v: 2, quellen: {} });
});

test('RevenueCat: zwei Projekte zusammenrechnen', () => {
  const r = mergeProjects([
    { label: 'App A', currency: 'EUR', daily: [{ date: '2026-09-01', amount: 10, currency: 'EUR' }], revenue28: 100, mrr: 40, activeSubscriptions: 12, activeTrials: 2, note: null },
    { label: 'App B', currency: 'EUR', daily: [{ date: '2026-09-01', amount: 5, currency: 'EUR' }], revenue28: 50, mrr: 20, activeSubscriptions: 6, activeTrials: null, note: null },
  ]);
  assert.equal(r.currency, 'EUR');
  assert.equal(r.daily.length, 2); // collect.mergeSource summiert die gleichen Tage
  assert.deepEqual(r.balances, [{ amount: 150, currency: 'EUR', label: 'Umsatz letzte 28 Tage' }]);
  assert.equal(r.extra.mrr, 60);
  assert.equal(r.extra.activeSubscriptions, 18);
  assert.equal(r.extra.activeTrials, 2);
  assert.deepEqual(r.extra.projects.map((p) => p.label), ['App A', 'App B']);
  assert.match(r.note, /2 Projekte/);
});

test('RevenueCat: verschiedene Währungen bleiben getrennt', () => {
  const r = mergeProjects([
    { label: 'A', currency: 'EUR', daily: [], revenue28: 100, mrr: 10, activeSubscriptions: 1, activeTrials: 0, note: null },
    { label: 'B', currency: 'USD', daily: [], revenue28: 60, mrr: 5, activeSubscriptions: 2, activeTrials: 0, note: null },
  ]);
  assert.equal(r.currency, null);
  assert.deepEqual(r.balances.sort((a, b) => a.currency.localeCompare(b.currency)), [
    { amount: 100, currency: 'EUR', label: 'Umsatz letzte 28 Tage' },
    { amount: 60, currency: 'USD', label: 'Umsatz letzte 28 Tage' },
  ]);
});

test('RevenueCat: ein kaputtes Projekt blockiert das andere nicht', async () => {
  const cfg = { REVENUECAT_API_KEY: 'k1', REVENUECAT_PROJECT_ID: 'gut', REVENUECAT_API_KEY_2: 'k2', REVENUECAT_PROJECT_ID_2: 'kaputt' };
  const fetchJSON = async (url) => {
    if (url.includes('kaputt')) throw new Error('401 Unauthorized');
    if (url.includes('/charts/')) throw new Error('403 kein Chart-Recht');
    return { currency: 'EUR', metrics: [{ id: 'mrr', value: 33 }, { id: 'revenue', value: 99 }] };
  };
  // Ein Eintrag ist ein Projekt; der Sammellauf führt mehrere zusammen.
  const gut = await fetchData({ eintrag: { REVENUECAT_API_KEY: 'k1', REVENUECAT_PROJECT_ID: 'gut', label: 'App A' }, fetchJSON });
  assert.equal(gut.extra.mrr, 33);
  assert.match(gut.note, /Tagesverlauf nicht verfügbar/);
  await assert.rejects(() => fetchData({ eintrag: { REVENUECAT_API_KEY: 'k2', REVENUECAT_PROJECT_ID: 'kaputt' }, fetchJSON }), /401/);

  // Mehrere Einträge: Zahlen summiert, Projektliste aneinandergehängt, Fehler im Hinweis.
  const { vereine } = await import('../collect.js');
  const zwei = await fetchData({ eintrag: { REVENUECAT_API_KEY: 'k3', REVENUECAT_PROJECT_ID: 'auch-gut', label: 'App B' }, fetchJSON });
  const zusammen = vereine([gut, zwei], ['App C: 401 Unauthorized']);
  assert.equal(zusammen.extra.mrr, 66);
  assert.deepEqual(zusammen.extra.projects.map((p) => p.label), ['App A', 'App B']);
  assert.match(zusammen.note, /Nicht abrufbar: App C/);
  assert.match(zusammen.note, /2 Einträge zusammengerechnet/);
});

test('Quellen: ein Eintrag ist erst mit allen Pflichtwerten nutzbar', async () => {
  const { SOURCES, byId } = await import('../sources/index.js');
  assert.ok(!byId('wise').vollstaendig({}));
  assert.ok(byId('wise').vollstaendig({ WISE_API_TOKEN: 't', WISE_PROFILE_ID: '1' }));
  assert.ok(byId('admob').vollstaendig({ ADMOB_PUBLISHER_ID: 'pub-1' }));
  assert.ok(!byId('appstore').vollstaendig({ ASC_KEY_ID: 'k' }));
  // RevenueCat geht mit Schlüssel oder mit Login, aber nie ohne Projekt.
  assert.ok(byId('revenuecat').vollstaendig({ REVENUECAT_PROJECT_ID: 'p', REVENUECAT_API_KEY: 'k' }));
  assert.ok(byId('revenuecat').vollstaendig({ REVENUECAT_PROJECT_ID: 'p', oauth: true }));
  assert.ok(!byId('revenuecat').vollstaendig({ REVENUECAT_PROJECT_ID: 'p' }));
  // Jedes Pflichtfeld einer Quelle ist auch ein Formularfeld - sonst wäre es nicht einzugeben.
  for (const s of SOURCES) {
    const keys = new Set(s.meta.felder.map((f) => f.key));
    for (const k of s.meta.needs) assert.ok(keys.has(k), `${s.meta.id}: ${k} fehlt in felder`);
  }
});

test('RevenueCat: Projekt-ID aus kopierter Adresse herausziehen', () => {
  assert.equal(projektId('eabb7358'), 'eabb7358');
  assert.equal(projektId(' eabb7358/overview '), 'eabb7358');
  assert.equal(projektId('https://app.revenuecat.com/projects/eabb7358/overview'), 'eabb7358');
  assert.equal(projektId('app.revenuecat.com/projects/eabb7358?x=1'), 'eabb7358');
  assert.equal(projektId(''), '');
});

test('AdMob-Bericht: Impressionen und Klicks je App, fehlen sie, bleibt die Zeile wie bisher', () => {
  const r = parseReport([
    { header: { localizationSettings: { currencyCode: 'EUR' } } },
    { row: { dimensionValues: { DATE: { value: '20260901' }, APP: { value: 'ca~11', displayLabel: 'Swaply' } },
      metricValues: { ESTIMATED_EARNINGS: { microsValue: '4000000' }, IMPRESSIONS: { integerValue: '2500' }, CLICKS: { integerValue: '7' } } } },
  ]);
  assert.equal(r.apps[0].impressions, 2500);
  assert.equal(r.apps[0].clicks, 7);
});
