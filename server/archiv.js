// Geteilter Verlauf: junge Tage in `history`, ältere im Archiv.
//
// Der leichte Sammellauf im Worker (offene App, alle paar Minuten) liest und schreibt den
// Verlauf und rechnet daraus die Zusammenfassung. Lag darin alles bis zwei Jahre zurück,
// kostete das bei einem Jahr rund 10 ms CPU - so viel, wie der Worker überhaupt hat
// (docs/CLOUDFLARE.md). Darum bleiben in `history` nur die letzten ARCHIV_AB_TAGEN Tage.
// Was älter ist, verschiebt allein der Actions-Lauf (keine CPU-Grenze) ins Archiv und
// rechnet dort einmal vor, was die Zusammenfassung und die App davon brauchen:
//
//   u:<id>:archiv          roh, gleiche Form wie history - nur der Actions-Lauf liest es
//   u:<id>:archiv_monate   klein: Monatssummen je Quelle in der Anzeigewährung - liest
//                          jeder Sammellauf und /api/state für Monatsreihe und Guthaben
//   u:<id>:archiv_tage     groß: Tageswerte je Quelle und App, Impressionen - geht als
//                          Text unverändert über /api/archiv an die App
//
// Ein Tag gehört genau einem Teil: bis `bis` zählt nur das Archiv, danach nur history.
import { loadJSON, saveJSON, saveText } from './store.js';
import { toBase, round2 } from './fx.js';
import { zeilenKey } from './summary.js';
import { ukey } from './users.js';

// 120 Tage decken alles, was jüngere Rechnungen brauchen (90-Tage-Reihen, Vormonat) und
// was Quellen nachträglich noch ändern (AdMob und RevenueCat 60 Tage, Play und Apple monatlich).
export const ARCHIV_AB_TAGEN = 120;
// Kontostände braucht die Zusammenfassung nur für den laufenden Monat.
export const KONTO_TAGE = 62;
const TAGE_HOECHSTENS = 730, KONTEN_HOECHSTENS = 365;

// Erhöhen, wenn sich die Form von archiv_monate oder archiv_tage ändert: dann rechnet der
// nächste Actions-Lauf beide neu, auch wenn nichts archiviert wurde.
export const ARCHIV_FORM = 1;

const tagPlus = (ymd, n) => new Date(Date.parse(`${ymd}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);

export const leeresArchiv = () => ({ daily: {}, apps: {}, balances: {}, bis: null });

export const schluesselArchiv = (id) => ukey(id, 'archiv');
export const schluesselMonate = (id) => ukey(id, 'archiv_monate');
export const schluesselTage = (id) => ukey(id, 'archiv_tage');

// Verschiebt alle Tage bis heute−ARCHIV_AB_TAGEN aus history ins Archiv. Gleiche Tage im
// Archiv werden ersetzt: ein Nachholen (AdMob ein Jahr zurück) landet erst in history und
// korrigiert so im selben Lauf die alten Tage. Gibt zurück, ob sich etwas bewegt hat.
export function archiviere(history, archiv, { heute }) {
  const grenze = tagPlus(heute, -ARCHIV_AB_TAGEN);
  const kontoGrenze = tagPlus(heute, -KONTO_TAGE);
  let bewegt = false;

  for (const [id, tage] of Object.entries(history.daily || {})) {
    for (const d of Object.keys(tage)) {
      if (d > grenze) continue;
      (archiv.daily[id] ||= {})[d] = tage[d];
      delete tage[d];
      bewegt = true;
    }
  }
  for (const [q, proQuelle] of Object.entries(history.apps || {})) {
    for (const [appId, app] of Object.entries(proQuelle || {})) {
      const alt = Object.keys(app.daily || {}).filter((d) => d <= grenze);
      const altKz = Object.keys(app.kz || {}).filter((d) => d <= grenze);
      const ziel = archiv.apps[q]?.[appId];
      // Name und Plattform mitführen: Das Archiv rechnet die Zeilenschlüssel selbst und soll
      // dieselben bilden wie die Zusammenfassung, auch wenn die App umbenannt wurde.
      if (ziel) { ziel.name = app.name; if (app.platform) ziel.platform = app.platform; }
      if (!alt.length && !altKz.length) continue;
      const z = ziel || ((archiv.apps[q] ||= {})[appId] = { name: app.name, ...(app.platform ? { platform: app.platform } : {}), daily: {} });
      for (const d of alt) { z.daily[d] = app.daily[d]; delete app.daily[d]; }
      for (const d of altKz) { (z.kz ||= {})[d] = app.kz[d]; delete app.kz[d]; }
      bewegt = true;
    }
  }
  for (const d of Object.keys(history.balances || {})) {
    if (d > kontoGrenze) continue;
    archiv.balances[d] = history.balances[d];
    delete history.balances[d];
  }

  // Die Grenze wandert nur mit verschobenen Tagen; dazwischen hält history ohnehin keine älteren.
  if (bewegt && (!archiv.bis || grenze > archiv.bis)) archiv.bis = grenze;

  const tageAb = tagPlus(heute, -TAGE_HOECHSTENS), kontenAb = tagPlus(heute, -KONTEN_HOECHSTENS);
  for (const tage of Object.values(archiv.daily)) for (const d of Object.keys(tage)) if (d < tageAb) delete tage[d];
  for (const proQuelle of Object.values(archiv.apps)) {
    for (const app of Object.values(proQuelle)) {
      for (const d of Object.keys(app.daily || {})) if (d < tageAb) delete app.daily[d];
      for (const d of Object.keys(app.kz || {})) if (d < tageAb) delete app.kz[d];
    }
  }
  for (const d of Object.keys(archiv.balances)) if (d < kontenAb) delete archiv.balances[d];
  return bewegt;
}

// Was die Zusammenfassung (monate) und die App (tage) aus dem Archiv brauchen, in der
// Anzeigewährung. Kurs des Tages, an dem archiviert wird - ändert sich die Währung,
// rechnet der nächste Actions-Lauf beides neu (siehe passtArchiv).
export function archivSichten(archiv, fx, stand = new Date().toISOString()) {
  const euro = (byCur, nicht) => {
    let sum = 0;
    for (const cur in byCur) {
      const v = toBase(byCur[cur], cur, fx);
      if (v == null) { if (nicht) nicht[cur.toUpperCase()] = round2((nicht[cur.toUpperCase()] || 0) + byCur[cur]); } else sum += v;
    }
    return round2(sum);
  };
  const monate = {}, quellen = {}, nichtUmgerechnet = {};
  for (const [id, tage] of Object.entries(archiv.daily || {})) {
    const m = (monate[id] = {}), q = (quellen[id] = {});
    for (const d in tage) {
      const v = euro(tage[d], nichtUmgerechnet);
      if (v) q[d] = v;
      m[d.slice(0, 7)] = (m[d.slice(0, 7)] || 0) + v;
    }
    for (const k in m) m[k] = round2(m[k]);
  }
  // Je App-Zeile (wie in der Zusammenfassung: Name + Plattform) und Quelle die Tageswerte,
  // dazu Impressionen und Klicks. Welche Quellen zählen, entscheidet die App anhand der
  // Zusammenfassung - hier stehen alle.
  const apps = {};
  for (const [q, proQuelle] of Object.entries(archiv.apps || {})) {
    for (const [appId, app] of Object.entries(proQuelle || {})) {
      const key = zeilenKey(appId, app);
      if (!key) continue;
      const z = (apps[key] ||= { quellen: {} });
      const t = (z.quellen[q] ||= {});
      for (const d in app.daily || {}) {
        const v = euro(app.daily[d]);
        if (v) t[d] = round2((t[d] || 0) + v);
      }
      for (const d in app.kz || {}) {
        const k = ((z.kz ||= {})[d] ||= [0, 0]);
        k[0] += app.kz[d][0] || 0; k[1] += app.kz[d][1] || 0;
      }
    }
  }
  const kopf = { form: ARCHIV_FORM, stand, bis: archiv.bis, base: fx.base };
  return { monate: { ...kopf, monate, nichtUmgerechnet }, tage: { ...kopf, quellen, apps } };
}

// Sind die vorgerechneten Sichten noch die des Archivs und der Anzeigewährung?
export const passtArchiv = (archivMonate, archiv, base) => !!archivMonate
  && archivMonate.form === ARCHIV_FORM && archivMonate.base === base && archivMonate.bis === archiv.bis;

// Nur im Actions-Lauf: verschieben, und wenn sich etwas geändert hat, Archiv und beide
// Sichten schreiben. Gibt die gültigen Monatssummen zurück (oder null ohne Archiv).
//
// Reihenfolge, damit ein Abbruch an jeder Stelle nichts doppelt zählt und nichts verliert:
// Verschoben wird auf einer Kopie; zuerst gehen die Sichten hinaus, dann das rohe Archiv,
// erst danach verliert history die Tage. Stehen Tage dazwischen in beiden Teilen, zählt
// sie die Zusammenfassung nur einmal (bis `bis` allein aus archiv_monate).
export async function pflegeArchiv(id, history, archivMonate, fx, { heute }) {
  const archiv = (await loadJSON(schluesselArchiv(id))) || leeresArchiv();
  archiv.daily ||= {}; archiv.apps ||= {}; archiv.balances ||= {};
  const jung = { daily: structuredClone(history.daily || {}), apps: structuredClone(history.apps || {}), balances: { ...(history.balances || {}) } };
  const bewegt = archiviere(jung, archiv, { heute });
  if (!archiv.bis) return null;
  if (!bewegt && passtArchiv(archivMonate, archiv, fx.base)) return archivMonate;
  const sichten = archivSichten(archiv, fx);
  // Die Tage vor den Monaten: Wer die Monate mit neuem Stand sieht, findet die Tage schon vor.
  await saveText(schluesselTage(id), JSON.stringify(sichten.tage));
  await saveJSON(schluesselMonate(id), sichten.monate);
  if (bewegt) {
    await saveJSON(schluesselArchiv(id), archiv);
    Object.assign(history, jung);
  }
  return sichten.monate;
}
