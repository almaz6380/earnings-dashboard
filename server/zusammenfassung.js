// Die fertig gerechnete Zusammenfassung je Konto.
//
// /api/state rechnete sie bei jedem Aufruf aus dem ganzen Verlauf neu. Bei einem Jahr
// Verlauf kostete das rund 10 ms CPU, bei zwei Jahren rund 17 - der Worker hat 10 ms
// (docs/CLOUDFLARE.md). Jetzt rechnet sie der Sammellauf, der den Verlauf ohnehin gerade
// in der Hand hat, und /api/state reicht den gespeicherten Text nur noch weiter.
//
// Gespeichert wird eine Zeile Kopf, ein Zeilenumbruch, dann die Zusammenfassung als JSON.
// JSON.stringify schreibt keine rohen Zeilenumbrüche; der erste trennt also sicher. So
// liegt beides in einem Schlüssel, wird gemeinsam geschrieben und kann nie auseinanderlaufen,
// und zum Prüfen muss nur der kurze Kopf geparst werden.
import { saveText } from './store.js';
import { ukey } from './users.js';

// Erhöhen, wenn sich die Form der Zusammenfassung ändert (buildSummary), damit nach einem
// Deploy keine Zusammenfassung alter Form ausgeliefert wird. Vergessen ist nicht schlimm,
// aber sichtbar: bis zum nächsten Sammellauf sähe die App die alte Form.
export const FORM = 2;

export const schluessel = (id) => ukey(id, 'zusammenfassung');

export function kopfFuer(summary) {
  return { form: FORM, collectedAt: summary.collectedAt || null, heute: summary.todayDate, base: summary.baseCurrency };
}

export function verpacke(summary, text = JSON.stringify(summary)) {
  return `${JSON.stringify(kopfFuer(summary))}\n${text}`;
}

export function zerlege(roh) {
  if (typeof roh !== 'string') return null;
  const i = roh.indexOf('\n');
  if (i < 0) return null;
  try { return { kopf: JSON.parse(roh.slice(0, i)), text: roh.slice(i + 1) }; } catch { return null; }
}

// Gilt nur, solange nichts Neueres gesammelt wurde, derselbe Tag ist (alle Zeiträume hängen
// am heutigen Datum) und die Anzeigewährung dieselbe ist.
export function passt(kopf, { latest, heute, base }) {
  return !!kopf && kopf.form === FORM && kopf.heute === heute && kopf.base === base
    && kopf.collectedAt === (latest?.collectedAt || null);
}

export async function speichere(id, summary, text) {
  await saveText(schluessel(id), verpacke(summary, text));
}
