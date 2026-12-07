// Den Sammellauf in GitHub Actions von außen anstoßen (workflow_dispatch).
//
// Warum: GitHubs eigener Zeitplan hält nicht, was er verspricht - gemessen kamen 17 von
// rund 90 geplanten Läufen, mit Lücken von drei bis fünf Stunden (docs/CLOUDFLARE.md).
// App Store und Google Play hängen aber an diesem Lauf, weil sie mehr als die 10 ms CPU
// des Workers brauchen. Der Worker sammelt sie also nicht selbst, sondern bittet GitHub
// darum: beim Tippen auf „Aktualisieren" und mit seinem eigenen, verlässlichen Zeitplan
// (wrangler.toml, [triggers]). Ein Aufruf an GitHub kostet kaum CPU - Warten auf Netz zählt nicht.
//
// Braucht SAMMELN_TOKEN: ein feingranularer GitHub-Token, nur für dieses Repository, mit
// „Actions: Read and write". Ohne ihn bleibt alles wie vorher (nur GitHubs Zeitplan).
import { sperreSetzen, sperreLoesen } from './store.js';

const WORKFLOW = 'sammeln.yml';
// Höchstens ein Anstoß in diesem Abstand, gleich von wem. Ein Lauf braucht ein bis zwei
// Minuten; öfter anzustoßen stapelte nur wartende Läufe in GitHubs Warteschlange.
const ABSTAND_S = 5 * 60;
const SPERRE = 'anstoss:sammeln';

export const anstossEingerichtet = () => !!(process.env.SAMMELN_TOKEN && process.env.SAMMELN_REPO);

// Gibt { status } zurück: 'angestossen', 'gerade_erst' (innerhalb von ABSTAND_S schon
// geschehen), 'nicht_eingerichtet' oder 'fehler' samt Meldung für den Betreiber.
export async function stosseSammelnAn({ fetchFn = fetch } = {}) {
  if (!anstossEingerichtet()) return { status: 'nicht_eingerichtet' };
  if (!(await sperreSetzen(SPERRE, ABSTAND_S))) return { status: 'gerade_erst' };
  let antwort;
  try {
    antwort = await fetchFn(`https://api.github.com/repos/${process.env.SAMMELN_REPO}/actions/workflows/${WORKFLOW}/dispatches`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${process.env.SAMMELN_TOKEN}`,
        accept: 'application/vnd.github+json',
        'x-github-api-version': '2022-11-28',
        // GitHub lehnt Anfragen ohne User-Agent ab.
        'user-agent': 'einnahmen-worker',
        'content-type': 'application/json',
      },
      body: JSON.stringify({ ref: 'main' }),
    });
  } catch (e) {
    await sperreLoesen(SPERRE);
    return { status: 'fehler', meldung: `GitHub nicht erreichbar (${e.message}). Beim nächsten Mal wieder.` };
  }
  if (antwort.status === 204) return { status: 'angestossen' };
  // Gescheitert: Sperre wieder frei, damit der nächste Versuch nicht fünf Minuten wartet.
  await sperreLoesen(SPERRE);
  const grund = {
    401: 'SAMMELN_TOKEN ist ungültig oder abgelaufen. Neuen Token anlegen (docs/CLOUDFLARE.md) und als GitHub-Secret eintragen.',
    403: 'SAMMELN_TOKEN darf keine Actions starten. Beim Token „Actions: Read and write" für dieses Repository erlauben.',
    404: `GitHub findet ${process.env.SAMMELN_REPO}/${WORKFLOW} nicht, oder der Token gilt nicht für dieses Repository.`,
  }[antwort.status] || `GitHub antwortet ${antwort.status}.`;
  console.error(`Anstoß fehlgeschlagen: ${grund}`);
  return { status: 'fehler', meldung: grund };
}
