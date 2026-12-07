# Betrieb auf Cloudflare (seit 30.09.2026)

## Warum

Am 28.09.2026 hat Vercel den ganzen Hobby-Account pausiert, weil eine andere App ihr
Blob-Kontingent überschritten hatte. Einnahmen war damit tot, obwohl es selbst nichts
verbraucht hatte. Cloudflare Workers Free kostet nichts und sperrt bei Überschreitung
nur den einzelnen Aufruf, nie das Konto.

Die Schlüssel ließen sich von Vercel nicht mitnehmen: Alle bis auf die Redis-Zugänge
waren als „sensitive“ gespeichert und sind auch über die API nicht lesbar. Deshalb ist
`TOKEN_ENC_KEY` neu. Die mit dem alten Schlüssel verschlüsselten Zugangsdaten der Quellen
meldet `getConfig` jetzt als „nicht eingerichtet“, und die Quellen müssen einmal neu
verbunden werden. Konto und Verlauf liegen unverschlüsselt in Redis und sind erhalten.

## Was wo läuft

| Teil | Wo | Warum |
|---|---|---|
| API und Anmeldung | Worker `einnahmen` (`worker/index.js` → `server/routen.js`) | dieselben Handler wie lokal |
| Seiten und App-Dateien | Cloudflare Static Assets aus `client/dist` | wecken den Worker nicht, kosten nichts |
| „Aktualisieren“ in der App | Worker, **nur leichte Quellen** | Workers Free: 10 ms CPU je Aufruf |
| Geplanter Sammellauf, alle Quellen | GitHub Actions, `.github/workflows/sammeln.yml`, alle 15 Minuten, angestoßen vom Zeitplan des Workers | App Store und Play brauchen mehr als 10 ms CPU; GitHubs eigener Zeitplan ist unzuverlässig |
| „Liegt Neues vor?“ aus der offenen App | Worker, `/api/stand`, alle 15 s | ein Zeitstempel in einem Speicher-Befehl, damit der kurze Takt tragbar bleibt |
| Speicher | derselbe Upstash-Redis wie vorher | nichts umzuziehen |

Veröffentlicht wird automatisch bei jedem Push auf `main`
(`.github/workflows/deploy.yml`). Der Workflow überträgt die GitHub-Secrets als
Worker-Secrets zu Cloudflare.

## Regeln, die aus dem Umzug entstanden sind

- **Nichts im Worker darf mehr als 10 ms CPU brauchen.** Warten auf Netz zählt nicht,
  Rechnen schon. Deshalb:
  - Passwörter werden mit scrypt N=2048 gehasht (`scrypt-n2048.…`, rund 4 ms).
  - Alte N=16384-Hashes prüft der Worker gar nicht (`NUR_GUENSTIGE_HASHES`). Er meldet stattdessen, dass das Passwort einmal über „Passwort vergessen“ neu zu setzen ist.
  - Quellen mit `meta.schwer` (App Store, Google Play) holt nur der Actions-Lauf.
- **`/api/state` rechnet nicht, es reicht weiter.** Die Zusammenfassung rechnet der Sammellauf und legt sie
  als Text unter `u:<id>:zusammenfassung` ab (`server/zusammenfassung.js`): eine Zeile Kopf (Form, Lauf, Tag,
  Währung), dann das JSON. `/api/state` holt sie mit `latest` in einem MGET und schickt sie unverändert, solange
  der Kopf passt, sonst wird wie früher gerechnet und neu abgelegt. Gemessen am 07.12.2026 (Node, 10 Apps,
  alle Tage mit Betrag): 0,2 ms bei 120 Tagen, 0,8 ms bei 730. Selbst gerechnet waren es rund 3, 10 und 17 ms
  bei 120, 400 und 730 Tagen (vor dem Umbau auf `summenJeBereich` über 50 ms bei 730).
  Ändert sich die Form der Zusammenfassung, `FORM` in `server/zusammenfassung.js` erhöhen.
- **Der Verlauf ist geteilt (seit 07.12.2026).** Der leichte Lauf liest und schreibt den Verlauf und rechnet die
  Zusammenfassung; mit dem ganzen Verlauf kostete das bei zwei Jahren rund 22 ms. Darum hält `u:<id>:history` nur
  die letzten 120 Tage (Kontostände 62), der Rest liegt im Archiv (`server/archiv.js`):

  | Schlüssel | Inhalt | schreibt | liest |
  |---|---|---|---|
  | `u:<id>:history` | junge Tage, dazu Quellenstatus, Auszahlungen, App-Namen aller Apps | jeder Lauf | jeder Lauf |
  | `u:<id>:archiv` | ältere Tage roh, gleiche Form | nur Actions/CLI | nur Actions/CLI |
  | `u:<id>:archiv_monate` | Monatssummen je Quelle in Anzeigewährung, ~1 KB | Actions | jeder Lauf, `/api/state` |
  | `u:<id>:archiv_tage` | Tageswerte je Quelle und App, Impressionen, ~300 KB | Actions | `/api/archiv` → App |

  Ein Tag zählt genau einmal: bis `bis` nur aus dem Archiv, danach nur aus `history` - auch wenn ein Lauf zwischen
  den Schreibvorgängen abbrach und ein Tag kurz in beiden steht. Gemessen (Node, 10 Apps): leichter Lauf rund 3 ms,
  gleich wie lang das Archiv ist. Archivieren und das einmalige Nachholen von einem Jahr AdMob (`nachholen`,
  vermerkt in `history.sources.admob.nachgeholt`) laufen nur im Actions-Lauf. Die App holt `/api/archiv`, wenn sich
  `archiv.stand` in der Zusammenfassung ändert, und setzt die Teile in `mitArchiv` (`client/src/analyse.js`) zusammen.
- **Sammeln nie in den Worker zurückholen.** Ein Cron-Trigger im Worker hätte dieselbe
  10-ms-Grenze. Der vorhandene (`scheduled` in `worker/index.js`) stößt nur den Actions-Lauf an.
- **Was die offene App im Takt fragt, muss `/api/stand` bleiben.** Die Oberfläche fragt
  alle 15 Sekunden nach dem Zeitstempel des letzten Laufs (alle 60 Sekunden, wenn der
  Tab nur offen steht) und lädt `/api/state` nur, wenn er sich geändert hat.
  `/api/state` in diesem Takt wäre zu teuer: Es schickt jedes Mal einige hundert KB
  und braucht mehr Speicher-Befehle, und nach einem neuen Lauf rechnet es.
  `/api/stand` kostet einen einzigen Befehl: Konto und letzter Lauf kommen in einem
  MGET, und geprüft wird nur das signierte Token.
- **Der Stundenverlauf ist so fein wie die Sammelläufe.** Keine Quelle liefert Stundenwerte.
  Jeder Lauf hält fest, wo der laufende Tag steht (`history.intraday`), und die Kurve „1T“
  zeigt diese Zwischenstände. Liegen Stunden zwischen zwei Läufen, steht der Zuwachs am
  späteren Punkt. Gespeichert wird nur bei Änderung, höchstens ein Punkt je Viertelstunde
  und nur für heute und gestern, damit der Verlauf klein und der Sammellauf im Worker unter der 10-ms-Grenze bleibt.
- **Auf GitHubs Zeitplan ist kein Verlass.** Gemessen am 05.10.2026: 17 von rund 90
  geplanten Sammelläufen in fünf Tagen, Abstände von drei bis fünf Stunden, Minuten
  beliebig. GitHub sagt für `schedule` keine Zeit zu und verwirft Läufe unter Last; ein
  kürzerer Zeitplan ändert daran nichts. Seit 07.12.2026 stößt deshalb der Worker den
  Lauf an (`server/anstoss.js`, `workflow_dispatch` über die GitHub-API): mit seinem eigenen
  Zeitplan (`wrangler.toml`, `[triggers]`, dieselben Zeiten), der pünktlich kommt, und beim
  Tippen auf „Aktualisieren“. Höchstens ein Anstoß in fünf Minuten (`anstoss:sammeln` in
  Redis). Der Worker sammelt dabei nicht selbst, er schickt nur eine Anfrage an GitHub - das
  passt in die 10 ms. GitHubs eigener Zeitplan bleibt als Rückfall; doppelte Läufe stellt die
  `concurrency`-Gruppe hintereinander, und die Sperre verhindert, dass sie sich überschreiben.
  Braucht das Secret `SAMMELN_TOKEN` (siehe unten); ohne ihn bleibt es beim GitHub-Zeitplan.
  Ob er ankam, zeigt `/api/health` unter `optional.anstoss`.
- **Die Kontingente, an denen der Takt hängt.** Cloudflare Workers Free: 100.000 Aufrufe
  am Tag — der 15-Sekunden-Takt braucht höchstens 5.760. Upstash-Redis zählt Befehle:
  ganztägig offene App rund 4.000–8.000 am Tag (Takt plus ein Sammellauf alle 5 Minuten
  mit etwa sieben Befehlen). Beim Ändern der Takte (`SCHNELL_MS`, `RUHE_MS`, `AUTO_MS`
  in `client/src/App.jsx`) zuerst im Upstash-Verbrauch nachsehen, was der Tarif erlaubt.
- **`api/index.js` und `vercel.json` bleiben vorerst liegen.** Sie stören den Worker nicht
  und erlauben den Rückweg, falls Vercel je wieder gebraucht wird.

## GitHub-Secrets

Eintragen unter Settings → Secrets and variables → Actions. Leere Secrets überschreiben
bei Cloudflare nichts.

| Name | Pflicht | Woher |
|---|---|---|
| `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID` | ja | Cloudflare → Profil → API-Token („Cloudflare Workers bearbeiten“) |
| `KV_REST_API_URL`, `KV_REST_API_TOKEN` | ja | Vercel → Projekt `einnahmen` → Settings → Environment Variables (Augen-Symbol) |
| `TOKEN_ENC_KEY` | ja | frei gewählt, mindestens 16 Zeichen. **Nie wieder ändern**, sonst sind alle hinterlegten Zugangsdaten unlesbar |
| `SESSION_SECRET` | nein | wird beim ersten Deploy einmalig erzeugt |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | für AdMob, AdSense und Play | Google Cloud → APIs & Dienste → Anmeldedaten |
| `REVENUECAT_CLIENT_ID`, `REVENUECAT_CLIENT_SECRET` | für RevenueCat per Login | RevenueCat → Projekt → Einstellungen |
| `TELEGRAM_BOT_TOKEN`, `TELEGRAM_BOT_NAME` | für die Tagesmeldung | @BotFather → `/mybots` → Bot → API Token |
| `RESEND_API_KEY`, `MAIL_FROM` | für „Passwort vergessen“ | resend.com → API Keys |
| `SAMMELN_TOKEN` | für pünktliche Sammelläufe | GitHub → Settings → Developer settings → Fine-grained tokens: nur dieses Repository, Berechtigung „Actions: Read and write“. Läuft er ab, meldet „Aktualisieren“ das und es bleibt beim GitHub-Zeitplan |
| `BASE_CURRENCY`, `SIGNUP`, `APP_ORIGINS`, `PUBLIC_URL`, `CRON_SECRET` | nein | wie in `README.md` |

In Google Cloud und bei RevenueCat müssen die Weiterleitungsadressen auf die neue
Adresse zeigen. Der Deploy-Lauf nennt sie in seiner Zusammenfassung:
`https://einnahmen.<subdomain>.workers.dev/api/google/callback` bzw. `…/api/revenuecat/callback`.
