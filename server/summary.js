// Aus Verlauf + Wechselkursen die Anzeige-Daten bauen: KPIs, Tages-/Monatsreihen, Auszahlungen, Kontostände.
import { toBase, round2 } from './fx.js';
import { SOURCES } from './sources/index.js';

const ADS = ['admob', 'adsense'];
const SUBS_ESTIMATE = 'revenuecat';
const STORES = ['appstore', 'play'];

// Namen gleicher Apps aus verschiedenen Quellen zusammenführen: Klein schreiben, alles außer Buchstaben/Ziffern weg.
// Ein Untertitel nach Doppelpunkt oder Gedankenstrich zählt nicht mit: im App Store heißt
// eine App oft „Swaply: Swap Your Habits", bei Google Play nur „Swaply" - sonst stünde
// dieselbe App zweimal in der Liste.
const normKey = (s) => s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]/g, '');
export const appKey = (name) => {
  const s = String(name || '');
  const kurz = normKey(s.split(/:| [-–—|] /)[0]);
  return kurz || normKey(s);
};

// Was Google seit der letzten Auszahlung schuldet: das offene Guthaben plus alles, was
// noch nicht darin steht. Google schreibt die Einnahmen eines Monats erst in den ersten
// Tagen des Folgemonats gut; bis dahin steht das Guthaben still, und genau das sah nach
// „wächst seit Wochen nicht" aus. Hat sich das Guthaben in diesem Monat schon bewegt
// (Gutschrift oder Auszahlung), reicht es bis Ende Vormonat, sonst nimmt die Rechnung
// bis zum 8. an, dass der Vormonat noch fehlt.
// AdMob zählt mit, weil es bei gleicher Publisher-ID dasselbe Guthaben ist.
export function seitAuszahlung({ eurDaily, offen, verlauf, today, waehrung = null, base = null, monate = null }) {
  const monat = today.slice(0, 7);
  const [y, m] = monat.split('-').map(Number);
  const vormonat = new Date(Date.UTC(y, m - 2, 1)).toISOString().slice(0, 7);
  const bewegt = verlauf.some(([d, v], i) => i > 0 && d.startsWith(monat) && Math.abs(v - verlauf[i - 1][1]) > 0.005);
  const von = bewegt || Number(today.slice(8, 10)) >= 8 ? `${monat}-01` : `${vormonat}-01`;
  const summeAb = (id) => round2(Object.entries(eurDaily[id] || {})
    .filter(([d]) => d >= von && d <= today).reduce((s, [, v]) => s + v, 0));
  // Getrennt nach Apps (AdMob) und Webseiten (AdSense): beide landen im selben Guthaben,
  // und ohne die Trennung war nicht zu erkennen, woher das Geld eigentlich kommt.
  const nach = Object.fromEntries(ADS.map((id) => [id, summeAb(id)]));
  const laufend = round2(nach.admob + nach.adsense);
  const heute = round2(ADS.reduce((a, id) => a + (eurDaily[id]?.[today] || 0), 0));
  // Die Grenze gilt in der Währung des Kontos. Weicht sie von der Anzeigewährung ab,
  // wäre jede umgerechnete Grenze eine andere als die, die Google anwendet.
  const schwelle = waehrung && (!base || waehrung === base) ? SCHWELLEN[waehrung] ?? null : null;
  // Der letzte schon gebuchte Monat ist der vor `von`.
  const [vy, vm] = von.split('-').map(Number);
  const gebuchtBis = new Date(Date.UTC(vy, vm - 2, 1)).toISOString().slice(0, 7);
  // Monatssummen samt Archiv, sonst nur aus den Tageswerten, die da sind.
  const herkunft = herkunftGuthaben({ monate: monate || monateAus(eurDaily), offen, bis: gebuchtBis });
  return { wert: round2(offen + laufend), offen: round2(offen), laufend, von, nach, heute, schwelle, herkunft };
}

// Monatssummen von AdMob und AdSense aus Tageswerten, in der Form, die herkunftGuthaben liest.
export function monateAus(eurDaily) {
  const out = {};
  for (const id of ADS) {
    for (const d in eurDaily[id] || {}) ((out[d.slice(0, 7)] ||= { admob: 0, adsense: 0 })[id] += eurDaily[id][d]);
  }
  return out;
}

// Aus { quelle: { monat: € } } die Form { monat: { admob, adsense } } für herkunftGuthaben.
function monatsSummenAds(jeMonat) {
  const out = {};
  for (const id of ADS) for (const [m, v] of Object.entries(jeMonat[id] || {})) ((out[m] ||= { admob: 0, adsense: 0 })[id] += v);
  return out;
}

// Mindestbetrag für eine Auszahlung, wie Google ihn für AdSense (und damit auch AdMob) nennt.
const SCHWELLEN = { EUR: 70, USD: 100 };

// Google meldet das offene Guthaben nur als eine Zahl. Woher es stammt, lässt sich aber
// schätzen: Gebucht werden ganze Monate, also steckt im Guthaben der letzte gebuchte Monat,
// davor der vorletzte und so weiter, bis die Summe erreicht ist - frühere Monate sind schon
// ausgezahlt. Je Monat wird nach dem Verhältnis von AdMob und AdSense aufgeteilt. Geschätzt,
// weil die gebuchten Beträge von den Tageschätzungen um ein paar Prozent abweichen.
// Was vor Beginn der Aufzeichnung liegt, bleibt `unbekannt` statt geraten.
export function herkunftGuthaben({ monate, eurDaily, offen, bis }) {
  const ergebnis = { admob: 0, adsense: 0, unbekannt: 0 };
  let rest = offen;
  if (!(rest > 0)) return ergebnis;
  // Monatssummen je Werbequelle: { 'YYYY-MM': { admob, adsense } }. Sie kommen aus dem
  // jungen Verlauf und dem Archiv zusammen; ältere Tageswerte hat der Worker gar nicht.
  const monatsSumme = monate || monateAus(eurDaily || {});
  const erster = Object.keys(monatsSumme).sort()[0] || null;
  let mo = bis;
  while (rest > 0.005 && erster && mo >= erster) {
    const z = monatsSumme[mo] || { admob: 0, adsense: 0 };
    const t = z.admob + z.adsense;
    if (t > 0) {
      const anteilig = Math.min(1, rest / t);
      ergebnis.admob += z.admob * anteilig;
      ergebnis.adsense += z.adsense * anteilig;
      rest -= t * anteilig;
    }
    const [jj, mm] = mo.split('-').map(Number);
    mo = new Date(Date.UTC(jj, mm - 2, 1)).toISOString().slice(0, 7);
  }
  ergebnis.unbekannt = rest > 0.005 ? round2(rest) : 0;
  ergebnis.adsense = round2(ergebnis.adsense);
  // Rundungsrest dem AdMob-Teil zuschlagen, damit die drei Teile genau das Guthaben ergeben.
  ergebnis.admob = round2(offen - ergebnis.adsense - ergebnis.unbekannt);
  return ergebnis;
}

// Alle Zeiträume in einem Durchgang. Vorher lief je Zeitraum ein eigener Filter über alle
// Tage; bei zwei Jahren Verlauf und zehn Apps kostete das allein ein Vielfaches der 10 ms CPU,
// die der Worker je Aufruf hat.
const summenJeBereich = (daily, ranges) => {
  const namen = Object.keys(ranges);
  const grenzen = namen.map((k) => ranges[k]);
  const werte = new Array(namen.length).fill(0);
  for (const d in daily) {
    const v = daily[d];
    for (let j = 0; j < grenzen.length; j++) if (d >= grenzen[j][0] && d <= grenzen[j][1]) werte[j] += v;
  }
  return Object.fromEntries(namen.map((k, j) => [k, round2(werte[j])]));
};

// Schleife statt Object.fromEntries(Object.entries(...).filter(...)): das Zwischenpaar je Tag
// war bei zwei Jahren Verlauf der teuerste Einzelposten in buildSummary.
const nurMitBetrag = (daily) => {
  const out = {};
  for (const d in daily) if (daily[d]) out[d] = daily[d];
  return out;
};

// Eine Zeile je App und Plattform: iOS und Android sind im Store getrennte Apps und
// sollen einzeln sichtbar sein. Was ohne Plattform kommt (RevenueCat je Projekt),
// bekommt eine eigene Zeile ohne Zusatz, statt einer Plattform zugeschlagen zu werden.
export const zeilenKey = (appId, app) => {
  const basis = appKey((app?.name || appId).trim());
  if (!basis) return null;
  return app?.platform ? `${basis}:${app.platform}` : basis;
};

// `archivMonate`: die Monatssummen des Archivs (server/archiv.js). Tage bis `archivMonate.bis`
// zählen nur von dort, jüngere nur aus `history` - so zählt ein Tag, der nach einem
// abgebrochenen Lauf kurz in beiden Teilen steht, trotzdem nur einmal.
export function buildSummary(history, fx, latest = null, now = new Date(), archivMonate = null) {
  // In anderer Währung vorgerechnet (Währung gerade umgestellt): lieber ohne Archiv, bis der
  // nächste Actions-Lauf es neu rechnet, als zwei Währungen zu mischen.
  if (archivMonate && archivMonate.base !== fx.base) archivMonate = null;
  const archivBis = archivMonate?.bis || null;
  const imArchiv = (d) => archivBis != null && d <= archivBis;
  const today = now.toISOString().slice(0, 10);
  const meta = Object.fromEntries(SOURCES.map((s) => [s.meta.id, s.meta]));
  const dstr = (n) => new Date(now.getTime() - n * 86400000).toISOString().slice(0, 10);
  const monthStart = today.slice(0, 7) + '-01';
  const lm = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
  const lastMonthStart = lm.toISOString().slice(0, 10);
  const lastMonthEnd = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 0)).toISOString().slice(0, 10);
  const ranges = { today: [today, today], yesterday: [dstr(1), dstr(1)], d7: [dstr(6), today], d30: [dstr(29), today], month: [monthStart, today], lastMonth: [lastMonthStart, lastMonthEnd] };

  // Währungen, die die Kursquelle nicht führt (z. B. VND). Beträge mitzählen, damit
  // sichtbar wird, um wie viel Geld es überhaupt geht - sonst sieht es aus wie null.
  const unconverted = new Map();
  const nichtUmgerechnet = (cur, amount, date) => {
    const c = String(cur || '').toUpperCase();
    if (!c) return;
    const e = unconverted.get(c) || { currency: c, d30: 0, gesamt: 0 };
    const a = Number(amount) || 0;
    e.gesamt = round2(e.gesamt + a);
    if (date && date >= ranges.d30[0] && date <= ranges.d30[1]) e.d30 = round2(e.d30 + a);
    unconverted.set(c, e);
  };

  // Tages-EUR je Quelle
  const eurDaily = {};
  for (const [id, days] of Object.entries(history.daily || {})) {
    eurDaily[id] = {};
    for (const [date, byCur] of Object.entries(days)) {
      if (imArchiv(date)) continue;
      let sum = 0;
      for (const [cur, amt] of Object.entries(byCur)) {
        const v = toBase(amt, cur, fx);
        if (v == null) nichtUmgerechnet(cur, amt, date); else sum += v;
      }
      eurDaily[id][date] = round2(sum);
    }
  }

  // Quellen, die nur noch im Archiv Tage haben, gibt es trotzdem - sonst fiele eine
  // abgeschaltete Quelle aus der Monatsreihe, sobald ihre Tage archiviert sind.
  const archivMonatsSummen = archivMonate?.monate || {};
  const imArchivVorhanden = (id) => Object.keys(archivMonatsSummen[id] || {}).length > 0;
  for (const id of Object.keys(archivMonatsSummen)) eurDaily[id] ||= {};
  for (const [cur, betrag] of Object.entries(archivMonate?.nichtUmgerechnet || {})) nichtUmgerechnet(cur, betrag, null);

  // Abo-Umsatz: RevenueCat-Tageswerte, sonst Store-Erlöse (Apple Sales + Play), damit nichts doppelt zählt.
  const hasRcDaily = Object.keys(eurDaily[SUBS_ESTIMATE] || {}).length > 0 || imArchivVorhanden(SUBS_ESTIMATE);
  const earnedIds = [...ADS, ...(hasRcDaily ? [SUBS_ESTIMATE] : STORES)].filter((id) => eurDaily[id]);


  // Ein gemeldeter Null-Tag hat einen Eintrag, ein nicht gemeldeter Tag gar keinen.
  // Daraus lässt sich ablesen, bis wann eine Quelle überhaupt geliefert hat -
  // sonst ist "0,00 €" nicht von "noch keine Meldung" zu unterscheiden.
  //
  // Der laufende Tag bleibt dabei aussen vor, auch wenn eine Quelle ihn schon mit einer
  // Teilsumme belegt. Sonst wandert die Vergleichsbasis mitten am Tag auf heute, und
  // ein paar Stunden Umsatz stuenden neben vollen Tagen - das sah jeden Vormittag nach
  // Einbruch aus. Heute wird stattdessen als eigene Kachel gezeigt, als das, was es ist.
  const letzterGemeldeter = (id) => Object.keys(history.daily?.[id] || {}).filter((d) => d < today).sort().at(-1) || null;

  const bySource = {};
  const lastBalanceDate = Object.keys(history.balances || {}).sort().at(-1);
  for (const id of Object.keys(meta)) {
    const st = history.sources?.[id] || {};
    const r = summenJeBereich(eurDaily[id] || {}, ranges);
    const balances = (lastBalanceDate && history.balances[lastBalanceDate]?.[id]) || [];
    const balEntries = balances.map((b) => {
      const eur = toBase(b.amount, b.currency, fx);
      if (eur == null) nichtUmgerechnet(b.currency, b.amount, null);
      return { ...b, eur };
    });
    bySource[id] = {
      id, label: meta[id].label, art: meta[id].art, kind: meta[id].kind, google: !!meta[id].google,
      status: st.status || 'unconfigured', asOf: st.asOf || null, lastOk: st.lastOk || null, error: st.lastError || null,
      note: st.note || null, extra: st.extra || {}, currency: st.currency || null,
      countsInTotal: earnedIds.includes(id),
      ...r,
      balances: balEntries, balanceDate: balEntries.length ? lastBalanceDate : null,
      hasDaily: Object.keys(eurDaily[id] || {}).length > 0 || imArchivVorhanden(id),
      lastDayDate: letzterGemeldeter(id),
      lastDay: eurDaily[id]?.[letzterGemeldeter(id)] ?? null,
      // Alle Tageswerte mit Betrag: daraus rechnet „Analyse" jeden Zeitraum bis zwei Jahre
      // zurück, ohne dass der Server je Zeitraum rechnen muss (10 ms CPU im Worker).
      tage: nurMitBetrag(eurDaily[id] || {}),
    };
  }

  const kpis = {};
  for (const k of Object.keys(ranges)) kpis[k] = round2(earnedIds.reduce((a, id) => a + bySource[id][k], 0));
  // Jüngster Tag, den überhaupt eine zählende Quelle gemeldet hat, plus dessen Summe.
  const lastDayDate = earnedIds.map((id) => bySource[id].lastDayDate).filter(Boolean).sort().at(-1) || null;
  kpis.lastDay = lastDayDate
    ? round2(earnedIds.reduce((a, id) => a + (eurDaily[id]?.[lastDayDate] ?? 0), 0))
    : null;
  // Nicht jede Quelle ist gleich schnell. Wer an diesem Tag nichts gemeldet hat,
  // steuert 0 bei - das muss die Anzeige sagen, sonst wirkt die Summe vollständig.
  const mitTageswerten = earnedIds.filter((id) => bySource[id].hasDaily);
  const lastDaySources = mitTageswerten.filter((id) => eurDaily[id]?.[lastDayDate] != null).map((id) => meta[id].label);
  const lastDayFehlend = mitTageswerten.filter((id) => eurDaily[id]?.[lastDayDate] == null).map((id) => meta[id].label);

  // Der laufende Tag zaehlt in keinem Vergleichsfenster mit: AdMob und AdSense melden
  // ihn als Teilsumme und korrigieren sie bis zum Folgetag. Er wird nur separat gezeigt,
  // und dafuer muss die Anzeige wissen, wer ueberhaupt schon geliefert hat - sonst ist
  // "0,00" nicht von "noch nichts gemeldet" zu unterscheiden.
  const todaySources = mitTageswerten.filter((id) => eurDaily[id]?.[today] != null).map((id) => meta[id].label);
  const todayFehlend = mitTageswerten.filter((id) => eurDaily[id]?.[today] == null).map((id) => meta[id].label);

  // Tagesreihe (90 Tage) und Monatsreihe (24 Monate, damit es einen Vorjahresvergleich gibt) über alle Quellen mit Tageswerten
  const dailyIds = Object.keys(eurDaily).filter((id) => Object.keys(eurDaily[id]).length || imArchivVorhanden(id));
  const series = [];
  for (let i = 89; i >= 0; i--) {
    const date = dstr(i);
    const row = { date };
    let total = 0;
    for (const id of dailyIds) { row[id] = eurDaily[id][date] ?? 0; if (earnedIds.includes(id)) total += row[id]; }
    row.total = round2(total);
    series.push(row);
  }
  // Je Quelle einmal über alle Tage, nach Monat gesammelt - nicht 24-mal über alles.
  const jeMonat = {};
  for (const id of dailyIds) {
    const z = (jeMonat[id] = {});
    for (const d in eurDaily[id]) { const m = d.slice(0, 7); z[m] = (z[m] || 0) + eurDaily[id][d]; }
    // Der Monat an der Grenze steht teils im Archiv, teils hier: beide Teile addieren.
    for (const [m, v] of Object.entries(archivMonatsSummen[id] || {})) z[m] = (z[m] || 0) + v;
  }
  const monthly = [];
  for (let i = 23; i >= 0; i--) {
    const m = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1)).toISOString().slice(0, 7);
    const row = { month: m };
    let total = 0;
    for (const id of dailyIds) {
      row[id] = round2(jeMonat[id][m] || 0);
      if (earnedIds.includes(id)) total += row[id];
    }
    row.total = round2(total);
    monthly.push(row);
  }

  // Tatsächliche Auszahlungen (Play, Apple) je Monat
  const payouts = [];
  for (const [id, months] of Object.entries(history.payouts || {})) {
    for (const [month, byCur] of Object.entries(months)) {
      for (const [cur, amount] of Object.entries(byCur)) {
        const eur = toBase(amount, cur, fx);
        if (eur == null) nichtUmgerechnet(cur, amount, null);
        payouts.push({ source: id, label: meta[id]?.label || id, month, amount, currency: cur, eur });
      }
    }
  }
  payouts.sort((a, b) => b.month.localeCompare(a.month) || a.source.localeCompare(b.source));


  // Aufschlüsselung nach Apps: nur Quellen, die auch in die Gesamtsumme zählen (sonst doppelt).
  const appsByKey = new Map();
  for (const [id, proQuelle] of Object.entries(history.apps || {})) {
    if (!earnedIds.includes(id)) continue;
    for (const [appId, app] of Object.entries(proQuelle || {})) {
      const name = (app?.name || appId).trim();
      const basis = appKey(name);
      if (!basis) continue;
      const plattform = app?.platform || null;
      const key = zeilenKey(appId, app);
      let eintrag = appsByKey.get(key);
      if (!eintrag) {
        eintrag = { key, app: basis, plattform, name, icon: null, sources: {}, __daily: {}, kz: null };
        appsByKey.set(key, eintrag);
      }
      if (name.length > eintrag.name.length) eintrag.name = name;
      // Dieselbe App kann aus mehreren Quellen kommen; das erste gefundene Icon genügt.
      if (!eintrag.icon && app?.icon) eintrag.icon = app.icon;
      const proSrc = (eintrag.sources[id] ||= { id, label: meta[id]?.label || id, __daily: {} });
      const tageApp = app?.daily || {};
      for (const date in tageApp) {
        if (imArchiv(date)) continue;
        const byCur = tageApp[date];
        let sum = 0;
        for (const cur in byCur) {
          const amt = byCur[cur];
          const v = toBase(amt, cur, fx);
          if (v == null) { if (!unconverted.has(String(cur).toUpperCase())) nichtUmgerechnet(cur, 0, null); } else sum += v;
        }
        eintrag.__daily[date] = round2((eintrag.__daily[date] || 0) + sum);
        proSrc.__daily[date] = round2((proSrc.__daily[date] || 0) + sum);
      }
      // Impressionen und Klicks (nur AdMob). Zählwerte, keine Umrechnung; zusammengeführte
      // Einträge derselben Zeile werden addiert.
      // Der häufige Fall (eine Quelle je Zeile) übernimmt die Werte ohne Kopie.
      if (app?.kz && !eintrag.kz) eintrag.kz = app.kz;
      else if (app?.kz) {
        if (!eintrag.kzKopie) { eintrag.kz = structuredClone(eintrag.kz); eintrag.kzKopie = true; }
        for (const date in app.kz) {
          const z = (eintrag.kz[date] ||= [0, 0]);
          z[0] += app.kz[date][0] || 0; z[1] += app.kz[date][1] || 0;
        }
      }
    }
  }
  // Je App und je Quelle dieselben Zeiträume, damit die Anzeige zwischen 7 Tagen,
  // 30 Tagen und Monat umschalten kann, ohne dass die Quellenzeile stehen bleibt.
  const zeitraeume = (daily) => summenJeBereich(daily, ranges);
  const PLATTFORM = { ios: 'iOS', android: 'Android', web: 'Web' };
  const apps = [...appsByKey.values()].map((a) => ({
    key: a.key, app: a.app, plattform: a.plattform,
    name: a.plattform ? `${a.name} (${PLATTFORM[a.plattform] || a.plattform})` : a.name,
    icon: a.icon || null, ...zeitraeume(a.__daily),
    ...(a.kz ? { kz: a.kz } : {}),
    // Tageswerte selbst, nur Tage mit Betrag: daraus rechnet die Oberfläche jeden
    // Zeitraum, auch einen frei gewählten, ohne neuen Abruf.
    tage: nurMitBetrag(a.__daily),
    // Bei nur einer Quelle sind deren Tageswerte dieselben wie die der App. Sie doppelt zu
    // schicken verdoppelte die Antwort; die Oberfläche füllt sie in `vervollstaendige` nach.
    sources: Object.values(a.sources)
      .map(({ id, label, __daily }, _, alle) => ({ id, label, ...zeitraeume(__daily), ...(alle.length > 1 ? { tage: nurMitBetrag(__daily) } : {}) }))
      .sort((x, y) => y.d30 - x.d30),
  })).sort((a, b) => b.d30 - a.d30 || b.month - a.month || a.name.localeCompare(b.name));

  // Tagesreihe je App, dieselben 90 Tage wie `series` - damit der Verlauf zeigen kann,
  // welche App an welchem Tag wie viel beigetragen hat, nicht nur welche Quelle.
  const start = series[0]?.date || today;
  const mitWerten = [...appsByKey.values()].filter((a) => Object.entries(a.__daily).some(([d, v]) => d >= start && v));
  const appSeries = series.map(({ date }) => {
    const row = { date };
    for (const a of mitWerten) row[a.key] = a.__daily[date] ?? 0;
    return row;
  });

  // Zwischenstände des laufenden Tages und des Vortags, umgerechnet und auf die Quellen
  // beschränkt, die auch in die Summe zählen - so endet die Kurve bei derselben Zahl
  // wie die Kennzahl „Heute".
  const zwischenstaende = (datum) => (history.intraday?.[datum] || []).map((p) => {
    const eur = (byCur) => round2(Object.entries(byCur || {}).reduce((s, [cur, amt]) => s + (toBase(amt, cur, fx) ?? 0), 0));
    const punkt = { t: p.t, apps: {} };
    let total = 0;
    for (const id of earnedIds) {
      if (!p.q?.[id]) continue;
      punkt[id] = eur(p.q[id]);
      total += punkt[id];
      for (const [appId, byCur] of Object.entries(p.a?.[id] || {})) {
        const key = zeilenKey(appId, history.apps?.[id]?.[appId]);
        // Je App nach Quelle getrennt, damit die Zeile ihren Balken auch hier einfärben kann.
        if (key) (punkt.apps[key] ||= {})[id] = round2((punkt.apps[key]?.[id] || 0) + eur(byCur));
      }
    }
    punkt.total = round2(total);
    return punkt;
  });
  const intraday = { heute: zwischenstaende(today), gestern: zwischenstaende(dstr(1)) };

  const accountsEur = round2(['wise', 'paypal'].flatMap((id) => bySource[id].balances).filter((b) => b.eur != null).reduce((a, b) => a + b.eur, 0));
  const openEur = round2(['adsense'].flatMap((id) => bySource[id].balances).filter((b) => b.eur != null).reduce((a, b) => a + b.eur, 0));

  // Ohne AdSense fehlt das Guthaben, und eine Summe ab Monatsbeginn als „seit Auszahlung"
  // auszugeben wäre geraten.
  const verlauf = Object.keys(history.balances || {}).sort()
    .filter((d) => history.balances[d]?.adsense?.length)
    .map((d) => [d, history.balances[d].adsense.reduce((a, b) => a + (toBase(b.amount, b.currency, fx) ?? 0), 0)]);
  const googleSeitAuszahlung = bySource.adsense?.status && bySource.adsense.status !== 'unconfigured'
    ? seitAuszahlung({ eurDaily, offen: openEur, verlauf, today, base: fx.base,
      waehrung: bySource.adsense.balances?.[0]?.currency || null,
      // Monatssummen samt Archiv: das Guthaben reicht oft weiter zurück als der junge Verlauf.
      monate: monatsSummenAds(jeMonat) })
    : null;

  return {
    collectedAt: latest?.collectedAt || null,
    baseCurrency: fx.base,
    fxDate: fx.date,
    kpis,
    subsSource: hasRcDaily ? 'revenuecat' : 'stores',
    lastDayDate,
    lastDaySources,
    lastDayFehlend,
    todayDate: today,
    todaySources,
    todayFehlend,
    bySource,
    apps,
    series,
    monthly,
    payouts,
    appSeries,
    intraday,
    accountsEur,
    openEur,
    googleSeitAuszahlung,
    // Was der Client per /api/archiv nachladen kann; null, solange nichts archiviert ist.
    archiv: archivMonate?.bis ? { stand: archivMonate.stand || null, bis: archivMonate.bis } : null,
    // Nur melden, wo tatsächlich Geld fehlt. Eine Währung mit 0 (etwa Gratis-Downloads
    // in Vietnam) als Warnung anzuzeigen, behauptet eine Lücke, die es nicht gibt.
    unconverted: [...unconverted.values()].filter((u) => u.gesamt !== 0 || u.d30 !== 0).sort((a, b) => b.gesamt - a.gesamt),
    notify: latest?.notify || null,
  };
}
