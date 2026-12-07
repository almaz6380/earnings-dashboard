// Sammellauf: per Cron (Secret) für alle Konten, oder angemeldet für das eigene Konto.
import { cronOk, currentUser } from '../auth.js';
import { withCors } from '../cors.js';
import { runCollect, runCollectAll } from '../collect.js';
import { stosseSammelnAn } from '../anstoss.js';

export default withCors(async function handler(req, res) {
  res.setHeader('cache-control', 'no-store');
  // Im Cloudflare Worker gesetzt (wrangler.toml): nur die Quellen, die in 10 ms CPU passen.
  const nurLeicht = process.env.SAMMELN_NUR_LEICHT === '1';
  try {
    if (cronOk(req)) {
      // Benachrichtigung nur beim Cron-Lauf, nicht bei jedem Klick im Dashboard
      const out = await runCollectAll({
        notify: req.query?.notify !== '0',
        budgetMs: +(process.env.COLLECT_BUDGET_MS || 50_000),
        minAlterMs: +(process.env.COLLECT_MIN_ALTER_MS || 30_000),
        nurLeicht,
      });
      return res.status(200).json(out);
    }
    const u = await currentUser(req);
    if (!u) return res.status(401).json({ fehler: 'Nicht angemeldet.' });
    // Von Hand getippt: Die schweren Quellen (App Store, Play) holt der Worker nicht selbst,
    // er stößt dafür den Actions-Lauf an - gleichzeitig, das Warten kostet keine CPU.
    const vonHand = nurLeicht && req.query?.anstoss === '1';
    const [{ latest, laeuft }, anstoss] = await Promise.all([
      runCollect({ user: u, notify: false, nurLeicht }),
      vonHand ? stosseSammelnAn().catch((e) => ({ status: 'fehler', meldung: e.message })) : null,
    ]);
    // Läuft schon ein Sammellauf (Actions oder ein zweites Gerät), ist das kein Fehler:
    // sein Ergebnis holt die App von selbst, sobald er fertig ist.
    const out = laeuft ? { ...latest, laeuft: true } : { ...latest };
    if (anstoss) out.anstoss = anstoss;
    res.status(200).json(out);
  } catch (e) {
    res.status(500).json({ fehler: e.message });
  }
});
