# Hinweise für Claude Code

Privates Dashboard, das Einnahmen aus RevenueCat, AdMob, AdSense, App Store, Google Play,
Wise und PayPal in Euro an einer Stelle zeigt. Läuft lokal als Express-Server und seit
30.09.2026 als **Cloudflare Worker** (`worker/index.js`); der geplante Sammellauf läuft in
GitHub Actions. Warum und mit welchen Grenzen: **`docs/CLOUDFLARE.md` zuerst lesen.**
Vorher lief es auf Vercel als eine einzige Serverless-Funktion; die Regeln dazu unten
gelten nur noch für diesen Rückweg.

## Befehle

```bash
npm run dev      # Server und Client zusammen, lokal
npm test         # node --test server/test/*.test.js
npm run build    # baut client/dist
npm run collect  # einmaliger Sammellauf über die CLI
```

Vor jedem Push `npm test` **und** `npm run build` laufen lassen. Der Build ist der einzige
Ort, an dem Fehler im Client auffallen, es gibt keinen Typprüfer und kein Linting.

## Aufbau

| Ordner | Inhalt |
|---|---|
| `server/` | Express lokal, dazu Handler, die auch als Vercel-Funktion laufen |
| `server/sources/` | je Einnahmequelle ein Modul mit `meta`, `vollstaendig`, `fetchData` |
| `server/routen.js` | Zuordnung Pfad → Handler, für beide Betriebsarten |
| `client/` | React, Vite, recharts; `views/` sind die Reiter plus die App-Detailseite; `analyse.js` rechnet Zeiträume und Vergleiche |
| `worker/index.js` | Cloudflare-Einstieg: baut req/res nach, reicht an `server/routen.js` weiter |
| `api/index.js` | alter Vercel-Einstieg, nur noch als Rückweg |

## Regeln, die aus Schaden entstanden sind

- **Im Worker höchstens 10 ms CPU je Aufruf** (Cloudflare Workers Free). Rechnen zählt,
  Warten auf Netz nicht. Schwere Quellen tragen `meta.schwer` und laufen nur im
  Actions-Sammellauf; Passwörter nutzen scrypt N=2048. Einzelheiten in `docs/CLOUDFLARE.md`.

- **Nie zwei Sammelläufe gleichzeitig je Konto.** Beide lesen den Verlauf, mischen ihre
  Zahlen hinein und speichern - der spätere überschreibt den früheren. Seit die offene
  App alle fünf Minuten und der Actions-Lauf alle 15 Minuten sammeln, treffen sie sich
  regelmäßig. `runCollect` hält deshalb eine Sperre mit Verfall (`u:<id>:sperre`); wer
  sie nicht bekommt, ändert nichts und meldet `laeuft`.

- **Zwischenstände des Tages bleiben klein.** Die Dienste melden nur Tagessummen; der
  Stundenverlauf entsteht, weil jeder Sammellauf den Stand des laufenden Tages festhält
  (`history.intraday`, `merkeZwischenstand`). Der leichte Sammellauf im Worker liest den
  ganzen Verlauf, darum: ein Punkt nur bei Änderung, höchstens einer je Viertelstunde, nur
  heute und gestern.

- **`/api/state` liefert die gespeicherte Zusammenfassung.** Der Sammellauf rechnet sie und
  legt sie ab (`server/zusammenfassung.js`), `/api/state` reicht sie unverändert weiter.
  Wer die Form von `buildSummary` ändert, erhöht `FORM` - sonst sieht die App bis zum
  nächsten Lauf die alte Form. Wer neben dem Sammellauf den Verlauf schreibt, muss
  `u:<id>:zusammenfassung` löschen, sonst bleibt der alte Stand stehen.

- **Der Verlauf ist geteilt.** `history` hält nur die letzten 120 Tage, Älteres liegt im Archiv
  (`server/archiv.js`, Tabelle in `docs/CLOUDFLARE.md`). Bis `archiv.bis` zählt nur das Archiv,
  danach nur `history` - wer Tage zählt, filtert an dieser Grenze, sonst zählt ein Tag doppelt.
  Das rohe Archiv fasst nur der Actions-Lauf an; der Worker liest höchstens `archiv_monate`. Wer
  die Form von `archiv_monate` oder `archiv_tage` ändert, erhöht `ARCHIV_FORM`.

- **Den Actions-Lauf stößt der Worker an.** GitHubs `schedule` liefert nur einen Bruchteil der
  Läufe. Der Worker ruft per eigenem Zeitplan (`wrangler.toml` `[triggers]`) und bei „Aktualisieren“
  `workflow_dispatch` auf (`server/anstoss.js`, Secret `SAMMELN_TOKEN`). Er sammelt dabei nie
  selbst die schweren Quellen; der Zeitplan im Worker darf nur anstoßen.

- **Eine einzige Vercel-Funktion.** Der Hobby-Tarif erlaubt zwölf pro Deployment, je
  Endpunkt eine Datei wären neunzehn. `vercel.json` leitet alles auf `api/index.js` um.
  Neue Endpunkte kommen nach `server/routen.js`, nicht als neue Datei in `api/`.
- **Vercel-Cron höchstens täglich.** Der Hobby-Tarif lehnt häufigere Zeitpläne ab und das
  Deployment scheitert. Den Viertelstundentakt gibt cron-job.org (`docs/START.md`, Schritt 8); der
  Server meldet deshalb höchstens einmal am Tag und überspringt gerade gesammelte Konten.
- **`CRON_SECRET` nur ASCII.** Vercel schickt den Wert als HTTP-Header; ein Umlaut darin
  lässt schon den Build scheitern. Für die anderen Geheimnisse gilt das nicht.
- **`TOKEN_ENC_KEY` ist nicht ersetzbar.** Er verschlüsselt die Zugangsdaten der Nutzer.
  Ein neuer Wert macht alle hinterlegten Schlüssel unlesbar; `getConfig` schluckt den
  Entschlüsselungsfehler und meldet die Quelle dann als „nicht eingerichtet".
- **Formularzustand vollständig aus dem Eintrag laden.** Der Server übernimmt aus dem
  Formular nur, was tatsächlich darin steht. Ein Feld, das die Oberfläche nicht einliest,
  lässt sich nie wieder abstellen und wirkt wie ein Geisterzustand.
- **Geheimnisse gehen nie an die App zurück.** Handler geben „gesetzt" und die letzten
  Zeichen aus, mehr nicht. `/api/health` nennt Namen und ja/nein, nie Werte.

## DSGVO-Nachzug (17.09.2026)

Die Datenschutzerklärung (`client/public/datenschutz.html`) war gut aufgebaut, stand
aber voller Platzhalter — „[Name des Betreibers]", „[EU-Region eintragen]" — und
nannte Telegram und ntfy als Auftragsverarbeiter mit Art.-28-Vertrag. Beides gibt
es nicht: Telegram (VAE) bietet keinen AVV an, ntfy.sh auch nicht. Sie sind jetzt
als vom Nutzer gewählte **Empfänger** beschrieben (wie eine E-Mail-Adresse), mit
Hinweis auf den fehlenden Angemessenheitsbeschluss bei Telegram. Betreiberdaten
eingetragen, Regionen benannt (Vercel fra1, Supabase Frankfurt laut `docs/START.md`
— **prüfen, ob das Projekt wirklich dort liegt**), neue Seite `impressum.html`
(§ 5 ECG), Link in der Fußzeile der App.

## Sprache und Stil

Bezeichner, Kommentare und Oberfläche sind deutsch, auch in neuem Code. Kommentare
erklären das Warum, nicht das Was. Fehlermeldungen richten sich an den Betreiber und
sagen, was zu tun ist, nicht nur was kaputt ist.

Commit-Nachrichten beschreiben in der Betreffzeile die Wirkung, nicht die Änderung, und
begründen im Text, warum es nötig war.

## Doku

`README.md` erklärt Aufbau und alle Quellen, `docs/START.md` führt Schritt für Schritt
durch das Aufsetzen auf Vercel samt der bekannten Stolperstellen, `docs/APP-STORE.md`
durch die native App.
