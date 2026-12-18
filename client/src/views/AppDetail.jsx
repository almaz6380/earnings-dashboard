import React, { useMemo } from 'react';
import { fmtMoney, fmtDay, fmtGanz, fmtProzent, SOURCE_ORDER } from '../format.js';
import { StapelSaeulen, TrendFlaeche, Legende, farbe } from '../charts.jsx';
import { Kachel } from '../components.jsx';
import { SERIE } from '../theme.js';
import AppIcon from '../AppIcon.jsx';
import { gruppiere, stufeFuer, kennzahlen, admobWerte, zerlegung, wochentage, summe, veraenderung, datenAb, abgedeckt, schluessel } from '../analyse.js';
import ZeitraumWahl, { useZeitraum } from '../ZeitraumWahl.jsx';
import Veraenderung, { vorzeichen } from '../Veraenderung.jsx';
import { addiere, mitVergleich, fmtFach } from './Analyse.jsx';

const PLATTFORM = { ios: 'iOS', android: 'Android', web: 'Web' };

// eCPM und Impressionen je Fach (Tag/Woche/Monat): eCPM aus den Summen, nicht als Schnitt
// der Tageswerte - ein Tag mit zehn Impressionen soll nicht so viel zählen wie einer mit zehntausend.
function anzeigenReihe(a, b, stufe) {
  const euro = a.sources.find((q) => q.id === 'admob')?.tage || {};
  const faecher = new Map();
  for (const z of gruppiere({}, b, stufe)) faecher.set(z.x, { x: z.x, i: 0, e: 0 });
  for (const d in a.kz || {}) {
    if (d < b.von || d > b.bis) continue;
    const f = faecher.get(schluessel(d, stufe));
    f.i += a.kz[d][0]; f.e += euro[d] || 0;
  }
  return [...faecher.values()].map((f) => ({ x: f.x, impressionen: f.i, ecpm: f.i ? Math.round((f.e / f.i) * 1000 * 100) / 100 : null }));
}

export default function AppDetail({ s, app: a, onZurueck, onApp }) {
  const cur = s.baseCurrency;
  const z = useZeitraum(s);
  const { bereich: b, vgl, vglGilt } = z;
  const stufe = stufeFuer(b);
  const fmtX = fmtFach(stufe);

  const kanaele = SOURCE_ORDER.map((id) => a.sources.find((q) => q.id === id)).filter(Boolean);
  const reihen = Object.fromEntries(kanaele.map((q) => [q.id, q.tage || {}]));
  const labels = Object.fromEntries(kanaele.map((q) => [q.id, q.label]));
  const gesamtAlle = useMemo(() => addiere(Object.values(s.bySource).filter((q) => q.countsInTotal).map((q) => q.tage)), [s]);

  const zeilen = useMemo(() => mitVergleich(
    gruppiere(reihen, b, stufe),
    vgl && vglGilt ? gruppiere({ g: a.tage }, vgl, stufe) : null,
    fmtX,
  ), [a, b.von, b.bis, vgl?.von, vgl?.bis, vglGilt, stufe]);

  const kJ = kennzahlen(a.tage, b);
  const kV = vgl && vglGilt ? kennzahlen(a.tage, vgl) : null;
  const d = (j, v) => veraenderung(j, v, !!kV);
  const alle = summe(gesamtAlle, b);
  const anteilJ = alle > 0 ? kJ.summe / alle : null;
  const alleV = kV ? summe(gesamtAlle, vgl) : null;
  const anteilV = kV && alleV > 0 ? kV.summe / alleV : null;

  const adJ = a.kz ? admobWerte([a], b) : null;
  const kzGilt = vgl && abgedeckt(vgl, datenAb([a.kz]));
  const adV = adJ && kzGilt ? admobWerte([a], vgl) : null;
  const grund = adJ && adV ? zerlegung({ e0: adV.euro, i0: adV.impressionen, e1: adJ.euro, i1: adJ.impressionen }) : null;
  const anzeigen = adJ ? anzeigenReihe(a, b, stufe) : null;

  // Dieselbe App auf der anderen Plattform: Gegenüberstellung, damit sichtbar wird, wo sie besser läuft.
  const geschwister = (s.apps || []).filter((x) => x.app === a.app && x.key !== a.key && x.plattform);
  const plattformen = a.plattform && geschwister.length ? [a, ...geschwister].map((x) => {
    const w = x.kz ? admobWerte([x], b) : null;
    return { x, summe: summe(x.tage, b), ecpm: w?.ecpm ?? null, impressionen: w?.impressionen ?? null };
  }) : null;

  return (
    <>
      <button className="btn klein leise zurueck" onClick={onZurueck}>‹ Alle Apps</button>
      <div className="app-kopf">
        <AppIcon src={a.icon} name={a.name} color={farbe(a.sources[0]?.id)} size={44} />
        <div>
          <h2 style={{ margin: 0 }}>{a.name}</h2>
          <div className="hinweis klein">{kanaele.map((q) => q.label).join(' · ')}{a.plattform ? ` · ${PLATTFORM[a.plattform] || a.plattform}` : ''}</div>
        </div>
      </div>

      <ZeitraumWahl z={z} />

      <div className="raster kpi">
        <Kachel label="Summe" wert={kJ.summe} cur={cur} delta={d(kJ.summe, kV?.summe)} davor={kV?.summe}
          fuss={kV ? `vorher ${fmtMoney(kV.summe, cur)}` : `${kJ.tage} Tage`} />
        <Kachel label="Ø pro Tag" wert={kJ.schnitt} cur={cur} delta={d(kJ.schnitt, kV?.schnitt)} davor={kV?.schnitt}
          fuss={kV ? `vorher ${fmtMoney(kV.schnitt, cur)}` : `an ${kJ.tageMitBetrag} von ${kJ.tage} Tagen`} />
        <Kachel label="Anteil an allem" wert={fmtProzent(anteilJ, 0)} delta={null}
          fuss={anteilV != null ? `vorher ${fmtProzent(anteilV, 0)}` : 'aller Einnahmen'} />
        <Kachel label="Bester Tag" wert={kJ.besterTag?.wert ?? 0} cur={cur} fuss={kJ.besterTag ? fmtDay(kJ.besterTag.date) : 'keiner'} />
        {adJ && (
          <>
            <Kachel label="Impressionen" wert={fmtGanz(adJ.impressionen)} delta={adV ? veraenderung(adJ.impressionen, adV.impressionen, true) : null}
              fuss={adV ? `vorher ${fmtGanz(adV.impressionen)}` : 'AdMob'} />
            <Kachel label="eCPM" wert={adJ.ecpm != null ? fmtMoney(adJ.ecpm, cur) : '–'} delta={adV ? veraenderung(adJ.ecpm, adV.ecpm, true) : null}
              fuss={adV ? `vorher ${fmtMoney(adV.ecpm, cur)}` : 'je 1.000 Impressionen'} />
            <Kachel label="Klickrate" wert={fmtProzent(adJ.ctr)} delta={adV ? veraenderung(adJ.ctr, adV.ctr, true) : null}
              fuss={`${fmtGanz(adJ.klicks)} Klicks`} />
          </>
        )}
      </div>

      {grund && (grund.menge || grund.preis) ? (
        <div className="karte grund">
          <h2>Woher die Veränderung bei AdMob kommt</h2>
          <div className="grund-zeilen">
            <div><span>Mehr oder weniger Anzeigen</span><b>{vorzeichen(grund.menge, cur)}</b></div>
            <div><span>Preis je Anzeige (eCPM)</span><b>{vorzeichen(grund.preis, cur)}</b></div>
            <div className="summe"><span>Zusammen</span><b>{vorzeichen(grund.menge + grund.preis, cur)}</b></div>
          </div>
          <p className="hinweis klein">„Anzeigen": was die veränderte Zahl der Impressionen zum alten eCPM ausmacht. „Preis": was der veränderte eCPM auf die jetzigen Impressionen ausmacht.</p>
        </div>
      ) : null}

      <div className="karte">
        <h2>Verlauf</h2>
        {vgl && vglGilt && <div className="hinweis klein vergleich-schluessel" style={{ marginBottom: 6 }}><i /> Vergleich</div>}
        <Legende ids={kanaele.map((q) => q.id)} labels={labels} />
        <div className="chart">
          <StapelSaeulen daten={zeilen} xKey="x" ids={kanaele.map((q) => q.id)} labels={labels} cur={cur} fmtLabel={fmtX} hoehe={220} vergleich={!!(vgl && vglGilt)} />
        </div>
      </div>

      {kanaele.length > 1 && (
        <div className="karte">
          <h2>Nach Kanal</h2>
          <Veraenderung cur={cur} vglGilt={!!(vgl && vglGilt)} mitVergleich={!!vgl}
            zeilen={kanaele.map((q) => ({ key: q.id, name: q.label, farbe: farbe(q.id), jetzt: summe(q.tage, b), davor: vgl ? summe(q.tage, vgl) : null }))} />
        </div>
      )}

      {anzeigen && (
        <div className="karte">
          <h2>eCPM <span className="zusatz">Einnahmen je 1.000 Impressionen</span></h2>
          <div className="chart">
            <TrendFlaeche daten={anzeigen} xKey="x" feld="ecpm" cur={cur} name="eCPM" fmtLabel={fmtX} hoehe={150}
              fmtWert={(v) => fmtMoney(v, cur)} color={SERIE.admob} />
          </div>
          <h2 style={{ marginTop: 14 }}>Impressionen</h2>
          <div className="chart">
            <TrendFlaeche daten={anzeigen} xKey="x" feld="impressionen" cur={cur} name="Impressionen" fmtLabel={fmtX} hoehe={150}
              fmtWert={fmtGanz} color={SERIE.revenuecat} />
          </div>
        </div>
      )}

      {plattformen && (
        <div className="karte">
          <h2>iOS und Android</h2>
          <div className="rollen">
            <table>
              <thead><tr><th>Plattform</th><th className="zahl">Summe</th><th className="zahl">eCPM</th><th className="zahl">Impr.</th></tr></thead>
              <tbody>
                {plattformen.map((p) => (
                  <tr key={p.x.key} className={p.x.key === a.key ? 'aktiv' : 'klickbar'} onClick={p.x.key === a.key ? undefined : () => onApp(p.x.key)}>
                    <td>{PLATTFORM[p.x.plattform] || p.x.plattform}{p.x.key !== a.key ? ' ›' : ''}</td>
                    <td className="zahl"><b>{fmtMoney(p.summe, cur)}</b></td>
                    <td className="zahl">{p.ecpm != null ? fmtMoney(p.ecpm, cur) : '–'}</td>
                    <td className="zahl">{p.impressionen != null ? fmtGanz(p.impressionen) : '–'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {kJ.tage >= 14 && (
        <div className="karte">
          <h2>Nach Wochentag <span className="zusatz">Ø je Tag</span></h2>
          <div className="chart">
            <StapelSaeulen daten={wochentage(a.tage, b)} xKey="tag" ids={['wert']} labels={{ wert: 'Ø' }} farben={{ wert: farbe(a.sources[0]?.id) }}
              cur={cur} fmtLabel={(t) => t} hoehe={150} />
          </div>
        </div>
      )}

      {a.kz ? null : (
        <p className="hinweis klein">Impressionen und eCPM gibt es nur für Apps mit AdMob.</p>
      )}
    </>
  );
}
