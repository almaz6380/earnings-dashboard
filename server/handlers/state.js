import { requireAuth } from '../auth.js';
import { withCors } from '../cors.js';
import { loadJSON, loadManyRaw } from '../store.js';
import { getRates } from '../fx.js';
import { emptyHistory, baseOf } from '../collect.js';
import { buildSummary } from '../summary.js';
import { ukey } from '../users.js';
import { schluessel, zerlege, passt, speichere } from '../zusammenfassung.js';
import { schluesselMonate } from '../archiv.js';

// Liefert die Zusammenfassung, die der letzte Sammellauf gerechnet hat - ohne sie anzufassen,
// darum kostet das kaum CPU, egal wie lang der Verlauf ist. Nur wenn sie fehlt oder nicht
// mehr passt (neuer Lauf, neuer Tag, andere Währung), wird wie früher neu gerechnet und das
// Ergebnis für die nächsten Aufrufe gespeichert.
export default withCors(requireAuth(async (req, res) => {
  res.setHeader('cache-control', 'no-store');
  res.setHeader('content-type', 'application/json; charset=utf-8');
  const u = req.user;
  const heute = new Date().toISOString().slice(0, 10);
  const base = baseOf(u);
  const [rohLatest, rohFertig] = await loadManyRaw([ukey(u.id, 'latest'), schluessel(u.id)]);
  let latest = null;
  try { latest = rohLatest ? JSON.parse(rohLatest) : null; } catch { /* wie kein Lauf */ }

  const fertig = zerlege(rohFertig);
  if (fertig && passt(fertig.kopf, { latest, heute, base })) return res.status(200).send(fertig.text);

  const [history, archivMonate] = await Promise.all([loadJSON(ukey(u.id, 'history')), loadJSON(schluesselMonate(u.id))]);
  let fx;
  try { fx = await getRates(base); } catch (e) { fx = { base, date: null, rates: {}, error: e.message }; }
  const summary = buildSummary(history || emptyHistory(), fx, latest, new Date(), archivMonate);
  if (fx.error) {
    // Ohne Kurse ist die Rechnung lückenhaft; die soll nicht für die nächsten Aufrufe stehen bleiben.
    summary.fxError = fx.error;
    return res.status(200).send(JSON.stringify(summary));
  }
  const text = JSON.stringify(summary);
  // Schlägt das Speichern fehl, gibt es trotzdem eine Antwort; der nächste Aufruf rechnet eben neu.
  await speichere(u.id, summary, text).catch(() => {});
  return res.status(200).send(text);
}));
