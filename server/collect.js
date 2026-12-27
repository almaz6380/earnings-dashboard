// Ein Sammellauf je Konto: alle eingerichteten Quellen abrufen, in den Verlauf mischen,
// Zusammenfassung speichern. Fehler einer Quelle blockieren die anderen nicht.
import { loadJSON, saveJSON, sperreSetzen, sperreLoesen } from './store.js';
import { getRates, normBase, round2 } from './fx.js';
import { SOURCES } from './sources/index.js';
import { buildSummary } from './summary.js';
import { speichere as speichereZusammenfassung } from './zusammenfassung.js';
import { pflegeArchiv, schluesselMonate } from './archiv.js';
import { ergaenzeIcons } from './icons.js';
import { sendDaily } from './notify.js';
import { getUser, listUserIds, ukey } from './users.js';
import { konfiguration, nutzbare, beschriftung } from './quellen.js';
import { googleFor } from './google/oauth.js';
import { revenuecatFor, konfiguriert as rcKonfiguriert } from './revenuecat/oauth.js';

export const emptyHistory = () => ({ daily: {}, payouts: {}, balances: {}, sources: {}, apps: {}, intraday: {} });

export const baseOf = (u) => normBase(u?.settings?.baseCurrency);

// Mehrere Einträge einer Quelle (zwei AdMob-Konten, drei RevenueCat-Projekte)
// ergeben eine einzige Antwort: Listen werden aneinandergehängt, Zahlen in `extra`
// summiert, Hinweise gesammelt. Was einzeln fehlschlägt, blockiert den Rest nicht.
export function vereine(teile, fehler = []) {
  const alle = (f) => teile.flatMap((t) => t[f] || []);
  const extra = {};
  for (const feld of new Set(teile.flatMap((t) => Object.keys(t.extra || {})))) {
    const werte = teile.map((t) => t.extra?.[feld]).filter((v) => v != null);
    if (!werte.length) continue;
    if (werte.every((v) => typeof v === 'number')) extra[feld] = round2(werte.reduce((a, b) => a + b, 0));
    else if (werte.every((v) => Array.isArray(v))) extra[feld] = werte.flat();
    else extra[feld] = werte[0];
  }
  const waehrungen = new Set(teile.map((t) => t.currency).filter(Boolean));
  const hinweise = teile.map((t) => t.note).filter(Boolean);
  if (fehler.length) hinweise.unshift(`Nicht abrufbar: ${fehler.join(' | ')}`);
  if (teile.length > 1) hinweise.push(`${teile.length} Einträge zusammengerechnet.`);
  return {
    currency: waehrungen.size === 1 ? [...waehrungen][0] : null,
    asOf: teile.map((t) => t.asOf).filter(Boolean).sort().at(-1) || new Date().toISOString(),
    daily: alle('daily'),
    payouts: alle('payouts'),
    apps: alle('apps'),
    // Nur Monate, die jeder Eintrag vollständig gelesen hat: sonst löschte der Bericht des
    // einen Kontos die Tage des anderen, das gerade nicht abrufbar war.
    ersetzt: fehler.length ? [] : (teile[0]?.ersetzt || []).filter((m) => teile.every((t) => t.ersetzt?.includes(m))),
    balance: null,
    balances: teile.flatMap((t) => t.balances || (t.balance ? [t.balance] : [])),
    extra,
    note: hinweise.join(' ') || null,
  };
}

// Einen einzelnen Eintrag abrufen. Getrennt, damit der Probeabruf beim Einrichten
// denselben Weg nimmt wie der Sammellauf.
export function zugaenge(u, src, eintrag) {
  return {
    eintrag,
    base: baseOf(u),
    google: src.meta.google ? googleFor(u.id, eintrag.google) : undefined,
    revenuecat: rcKonfiguriert() ? revenuecatFor(u.id) : undefined,
  };
}

// nurLeicht: Quellen mit meta.schwer (App-Store-Berichte entpacken, Play-ZIP samt
// tausender CSV-Zeilen) auslassen. Der Cloudflare Worker hat im Free-Tarif 10 ms CPU je
// Aufruf; diese beiden sprengen das. Sie holt der geplante Sammellauf in GitHub Actions
// (.github/workflows/sammeln.yml), der ohne diese Grenze läuft. Ihr Stand im Verlauf
// bleibt dabei unangetastet.
export async function runCollect({ user, userId, notify = true, nurLeicht = false } = {}) {
  const u = user || (await getUser(userId));
  if (!u) throw new Error('Konto nicht gefunden.');
  // Zwei Läufe gleichzeitig verlieren einander Daten: beide lesen den Verlauf, mischen
  // ihre Zahlen hinein und speichern - der spätere überschreibt den früheren. Seit die
  // offene App alle AUTO_MS und der Actions-Lauf alle 15 Minuten sammeln, treffen sie
  // sich regelmäßig. Also schreibt nur, wer die Sperre bekommt; der andere liefert den
  // gespeicherten Stand und meldet `laeuft`. Die App zeigt das Ergebnis des laufenden
  // Sammellaufs ohnehin von selbst, sobald er fertig ist (/api/stand).
  // Die Haltezeit deckt den jeweiligen Lauf ab: der leichte ist in Sekunden fertig,
  // der vollständige darf bis zum Zeitlimit des Workflows brauchen. Läuft etwas davon
  // ins Leere, verfällt die Sperre von selbst.
  const sKey = ukey(u.id, 'sperre');
  if (!(await sperreSetzen(sKey, nurLeicht ? 120 : 900))) {
    return { latest: await loadJSON(ukey(u.id, 'latest')), summary: null, laeuft: true };
  }
  try {
    return await sammeln(u, { notify, nurLeicht });
  } finally {
    await sperreLoesen(sKey);
  }
}

async function sammeln(u, { notify, nurLeicht }) {
  const started = Date.now();
  const cfg = konfiguration(u);
  const base = baseOf(u);
  const fx = await getRates(base);
  const hKey = ukey(u.id, 'history'), lKey = ukey(u.id, 'latest');
  const history = (await loadJSON(hKey)) || emptyHistory();
  const vorher = await loadJSON(lKey);
  // Nur die kleinen Monatssummen des Archivs; das Archiv selbst fasst allein der volle Lauf an.
  let archivMonate = await loadJSON(schluesselMonate(u.id));
  history.daily ||= {}; history.payouts ||= {}; history.balances ||= {}; history.sources ||= {}; history.apps ||= {}; history.intraday ||= {};
  const today = new Date().toISOString().slice(0, 10);
  const results = {};

  for (const src of SOURCES) {
    const id = src.meta.id;
    if (nurLeicht && src.meta.schwer) { results[id] = { status: 'spaeter' }; continue; }
    const s = (history.sources[id] ||= {});
    const liste = nutzbare(cfg, id);
    if (!liste.length) { results[id] = { status: 'unconfigured' }; s.status = 'unconfigured'; continue; }
    const t0 = Date.now();
    // Bei genau einem Eintrag darf die Quelle bereits geholte Tage überspringen.
    // Bei mehreren geht das nicht: die bekannten Tage stammen dann womöglich von
    // einem anderen Konto, und der zweite Eintrag würde sie stillschweigend auslassen.
    const einzeln = liste.length === 1;
    const knownDates = new Set(einzeln ? Object.keys(history.daily[id] || {}) : []);
    const knownMonths = new Set(einzeln ? Object.keys(history.payouts[id] || {}) : []);
    const teile = [], fehler = [];
    // Einmal weit zurückholen (AdMob: ein Jahr Beträge und Impressionen). Nur ohne CPU-Grenze;
    // die alten Tage wandern im selben Lauf ins Archiv, der Worker sieht sie nie.
    const nachholen = !nurLeicht && !s.nachgeholt;
    for (const [i, eintrag] of liste.entries()) {
      try {
        teile.push(await src.fetchData({ ...zugaenge(u, src, eintrag), knownDates, knownMonths, nachholen }));
      } catch (e) {
        fehler.push(`${beschriftung(src, eintrag, i)}: ${e.message.slice(0, 200)}`);
      }
    }
    if (!teile.length) {
      const msg = fehler.join(' | ') || 'Abruf fehlgeschlagen.';
      Object.assign(s, { status: 'error', lastError: msg.slice(0, 400), lastTry: new Date().toISOString() });
      results[id] = { status: 'error', error: msg.slice(0, 400), ms: Date.now() - t0 };
      continue;
    }
    const data = vereine(teile, fehler);
    leereMonate(history, id, data.ersetzt);
    mergeSource(history, id, data, today);
    mergeApps(history, id, data, today);
    if (nachholen && !fehler.length) s.nachgeholt = today;
    Object.assign(s, { status: 'ok', lastOk: new Date().toISOString(), lastError: null, asOf: data.asOf, note: data.note || null, extra: data.extra || {}, currency: data.currency });
    results[id] = { status: 'ok', ms: Date.now() - t0, days: data.daily?.length || 0, eintraege: teile.length, fehler: fehler.length || undefined };
  }

  // Icons erst nach allen Quellen: braucht die gesammelten Store-Kennungen.
  // Im leichten Lauf nicht: Die Play-Seiten sind groß, sie zu durchsuchen kostet CPU.
  if (!nurLeicht) {
    try { await ergaenzeIcons(history); } catch { /* ohne Icons ist der Lauf trotzdem gültig */ }
  }

  // Ältere Tage ins Archiv, nur im vollen Lauf: Er hat keine CPU-Grenze, und das Archiv ist
  // groß. Vor dem Speichern von history, damit kein Tag zwischendurch in keinem Teil steht.
  if (!nurLeicht) {
    try {
      archivMonate = await pflegeArchiv(u.id, history, archivMonate, fx, { heute: today });
    } catch (e) {
      // history bleibt dann vollständig; die Monatssummen neu laden, falls sie schon
      // geschrieben waren - sonst zählte die Zusammenfassung mit einer alten Grenze.
      console.error(`Archiv ${u.id}: ${e.message}`);
      try { archivMonate = await loadJSON(schluesselMonate(u.id)); } catch { /* alte Grenze, nur bis zum nächsten Lauf */ }
    }
  }

  merkeZwischenstand(history, today);
  pruneHistory(history);
  await saveJSON(hKey, history);
  const latest = { collectedAt: new Date().toISOString(), ms: Date.now() - started, fxDate: fx.date, results };
  // Tag und Ergebnis der letzten Meldung mitnehmen, sonst vergäße jeder Lauf, dass heute schon gemeldet wurde.
  if (vorher?.gemeldetAm) { latest.gemeldetAm = vorher.gemeldetAm; latest.notify = vorher.notify; }
  await saveJSON(lKey, latest);

  const summary = buildSummary(history, fx, latest, new Date(), archivMonate);
  // Höchstens eine Meldung am Tag. Läuft der externe Viertelstunden-Cron ohne notify=0,
  // kämen sonst 96 Nachrichten täglich aufs Telefon.
  if (notify && !schonGemeldet(vorher, today)) {
    try { latest.notify = await sendDaily(summary, u.settings || {}); } catch (e) { latest.notify = { error: e.message }; }
    latest.gemeldetAm = today;
    await saveJSON(lKey, latest);
  }
  // Fertig gerechnet ablegen: /api/state reicht sie dann nur weiter, statt den ganzen
  // Verlauf bei jedem Öffnen der App neu zu rechnen. Erst nach der Meldung, weil die
  // Zusammenfassung deren Ergebnis mitträgt.
  summary.notify = latest.notify || null;
  try { await speichereZusammenfassung(u.id, summary); } catch { /* dann rechnet /api/state selbst */ }
  return { latest, summary };
}

export const schonGemeldet = (latest, tag) => latest?.gemeldetAm === tag;

// Cron: alle Konten, die am längsten nicht dran waren zuerst, bis das Zeitbudget aufgebraucht ist.
// Was nicht mehr passt, kommt beim nächsten Lauf dran (Vercel begrenzt die Laufzeit einer Funktion).
// Konten, die jünger als minAlterMs gesammelt wurden, bleiben liegen: beim externen Cron hat
// sie meist gerade die offene App geholt, und zwei Läufe gleichzeitig verlieren einander Daten.
export async function runCollectAll({ notify = true, budgetMs = 50_000, minAlterMs = 0, nurLeicht = false, now = Date.now() } = {}) {
  const ids = await listUserIds();
  const konten = [];
  for (const id of ids) {
    const latest = await loadJSON(ukey(id, 'latest'));
    konten.push({ id, latest, last: latest?.collectedAt ? Date.parse(latest.collectedAt) : 0 });
  }
  konten.sort((a, b) => a.last - b.last);
  const out = { konten: konten.length, gelaufen: 0, fehler: 0, offen: 0, frisch: 0, gesperrt: 0, ms: 0 };
  const heute = new Date(now).toISOString().slice(0, 10);
  for (const k of konten) {
    // Wer heute noch eine Meldung bekommt, läuft trotzdem, sonst fiele sie aus, nur weil
    // die App kurz vor dem Morgen-Cron gesammelt hat.
    const meldetNoch = notify && !schonGemeldet(k.latest, heute);
    if (now - k.last < minAlterMs && !meldetNoch) { out.frisch++; continue; }
    if (Date.now() - now > budgetMs) { out.offen++; continue; }
    // Hielt die offene App gerade die Sperre, kommt dieses Konto beim nächsten Lauf
    // dran - auch die Tagesmeldung, denn gemeldetAm bleibt dann ungesetzt.
    try {
      const { laeuft } = await runCollect({ userId: k.id, notify, nurLeicht });
      if (laeuft) out.gesperrt++; else out.gelaufen++;
    } catch (e) { out.fehler++; console.error(`Sammellauf ${k.id}: ${e.message}`); }
  }
  out.ms = Date.now() - now;
  return out;
}

// Monate, die eine Quelle vollständig neu liefert, vorher leeren. Nötig bei Google Play: Der
// Finanzbericht löst die vorläufigen Verkäufe ab, und ein Tag, der nur im Verkaufsbericht
// stand, bliebe sonst neben der echten Auszahlung für immer stehen.
export function leereMonate(history, id, monate = []) {
  if (!monate?.length) return;
  const weg = (tage) => { for (const d of Object.keys(tage || {})) if (monate.includes(d.slice(0, 7))) delete tage[d]; };
  weg(history.daily?.[id]);
  for (const app of Object.values(history.apps?.[id] || {})) weg(app.daily);
}

export function mergeSource(history, id, data, today) {
  const d = (history.daily[id] ||= {});
  for (const row of data.daily || []) {
    if (!row?.date || typeof row.amount !== 'number' || !row.currency) continue;
    const cur = row.currency.toUpperCase();
    // Bei mehreren Zeilen gleicher Währung am selben Tag (z. B. Play-Transaktionen) summieren,
    // aber ein neuer Abruf ersetzt den alten Tageswert.
    if (!d[row.date] || d[row.date].__fresh !== today) d[row.date] = { __fresh: today };
    d[row.date][cur] = Math.round(((d[row.date][cur] || 0) + row.amount) * 100) / 100;
  }
  for (const v of Object.values(d)) delete v.__fresh;
  const p = (history.payouts[id] ||= {});
  for (const po of data.payouts || []) {
    if (!po?.month || typeof po.amount !== 'number' || !po.currency) continue;
    (p[po.month] ||= {})[po.currency.toUpperCase()] = po.amount;
  }
  const list = data.balances || (data.balance ? [data.balance] : []);
  if (list.length) {
    (history.balances[today] ||= {})[id] = list.map((b) => ({ amount: b.amount, currency: (b.currency || '').toUpperCase(), label: b.label || null }));
  }
}

// Tageswerte je App und Quelle. Struktur: apps[quelle][appId] = { name, daily: { datum: { WÄHRUNG: betrag } } }
export function mergeApps(history, id, data, today) {
  if (!data.apps?.length) return;
  const proQuelle = (history.apps[id] ||= {});
  const kzFrisch = new Set();
  for (const row of data.apps) {
    if (!row?.date || typeof row.amount !== 'number' || !row.currency || !row.id) continue;
    const app = (proQuelle[row.id] ||= { name: row.name || row.id, daily: {} });
    if (row.name) app.name = row.name;
    // Plattform für die iOS/Android-Aufteilung, Store-Kennung fürs Icon. Beides getrennt:
    // viele AdMob-Apps sind nicht mit dem Store verknüpft, ihre Plattform kennt AdMob trotzdem.
    if (row.platform) app.platform = row.platform;
    if (row.storeId) app.storeId = row.storeId;
    const cur = row.currency.toUpperCase();
    // Wie bei mergeSource: ein neuer Abruf ersetzt den Tageswert, statt ihn zu verdoppeln.
    if (!app.daily[row.date] || app.daily[row.date].__fresh !== today) app.daily[row.date] = { __fresh: today };
    app.daily[row.date][cur] = Math.round(((app.daily[row.date][cur] || 0) + row.amount) * 100) / 100;
    // Impressionen und Klicks als [i, k], so knapp wie möglich: der Worker liest den Verlauf
    // bei jedem /api/state. Ersetzen statt verdoppeln wie beim Betrag; `frisch` merkt sich,
    // welche Tage dieser Abruf schon neu begonnen hat (mehrere Konten, gleiche App).
    if (typeof row.impressions === 'number') {
      app.kz ||= {};
      const schluessel = `${row.id}|${row.date}`;
      if (!kzFrisch.has(schluessel)) { app.kz[row.date] = [0, 0]; kzFrisch.add(schluessel); }
      app.kz[row.date][0] += row.impressions;
      app.kz[row.date][1] += row.clicks || 0;
    }
  }
  for (const app of Object.values(proQuelle)) {
    for (const v of Object.values(app.daily)) delete v.__fresh;
  }
}

// Die Dienste melden nur Tagessummen. Den Verlauf innerhalb eines Tages gibt es darum nur,
// wenn jeder Lauf festhält, wo der laufende Tag gerade steht. Sparsam, weil der Worker den
// Verlauf bei jedem /api/state liest und rechnet: ein Punkt nur, wenn sich etwas geändert
// hat, und höchstens einer je Viertelstunde - der spätere ersetzt dann den früheren.
const VIERTELSTUNDE = 15 * 60000;
export function merkeZwischenstand(history, today, jetzt = new Date()) {
  const q = {}, a = {};
  for (const [id, tage] of Object.entries(history.daily || {})) {
    if (tage[today]) q[id] = { ...tage[today] };
  }
  for (const [id, proQuelle] of Object.entries(history.apps || {})) {
    for (const [appId, app] of Object.entries(proQuelle || {})) {
      if (app.daily?.[today]) (a[id] ||= {})[appId] = { ...app.daily[today] };
    }
  }
  // Solange keine Quelle den Tag gemeldet hat, gibt es nichts festzuhalten.
  if (!Object.keys(q).length) return;
  const punkte = ((history.intraday ||= {})[today] ||= []);
  const letzter = punkte.at(-1);
  if (letzter && JSON.stringify([letzter.q, letzter.a]) === JSON.stringify([q, a])) return;
  const punkt = { t: jetzt.toISOString(), q, a };
  const gleichesFach = letzter && Math.floor(Date.parse(letzter.t) / VIERTELSTUNDE) === Math.floor(jetzt.getTime() / VIERTELSTUNDE);
  if (gleichesFach) punkte[punkte.length - 1] = punkt; else punkte.push(punkt);
}

// Verlauf begrenzen: Tageswerte 2 Jahre, Guthaben-Snapshots 1 Jahr, Zwischenstände
// nur heute und gestern - mehr zeigt die Oberfläche nicht.
export function pruneHistory(history, now = new Date()) {
  const cutDaily = new Date(now.getTime() - 730 * 86400000).toISOString().slice(0, 10);
  const cutBal = new Date(now.getTime() - 365 * 86400000).toISOString().slice(0, 10);
  for (const d of Object.values(history.daily)) for (const k of Object.keys(d)) if (k < cutDaily) delete d[k];
  for (const quelle of Object.values(history.apps || {})) {
    for (const app of Object.values(quelle)) {
      for (const k of Object.keys(app.daily)) if (k < cutDaily) delete app.daily[k];
      for (const k of Object.keys(app.kz || {})) if (k < cutDaily) delete app.kz[k];
    }
  }
  for (const k of Object.keys(history.balances)) if (k < cutBal) delete history.balances[k];
  const cutIntra = new Date(now.getTime() - 86400000).toISOString().slice(0, 10);
  for (const k of Object.keys(history.intraday || {})) if (k < cutIntra) delete history.intraday[k];
}
