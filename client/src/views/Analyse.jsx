import React, { useMemo, useState } from 'react';
import { fmtMoney, fmtDay, fmtMonth, fmtGanz, fmtProzent, SOURCE_ORDER } from '../format.js';
import { StapelSaeulen, Legende, farbe } from '../charts.jsx';
import { Kachel, Leer } from '../components.jsx';
import { APP_FARBEN, APP_REST, SERIE } from '../theme.js';
import { runde } from '../kennzahlen.js';
import { gruppiere, stufeFuer, kennzahlen, admobWerte, zerlegung, wochentage, summe, veraenderung, datenAb, abgedeckt } from '../analyse.js';
import ZeitraumWahl, { useZeitraum } from '../ZeitraumWahl.jsx';
import Veraenderung from '../Veraenderung.jsx';

// Mehr Apps als Farben trennt das Auge im Stapel nicht; der Rest wird zusammengefasst.
const MAX_APPS = APP_FARBEN.length;
const REST = '__uebrige';
const OHNE_APP = '__ohneApp';

const STUFEN = [{ id: 'tag', t: 'Tage' }, { id: 'woche', t: 'Wochen' }, { id: 'monat', t: 'Monate' }];

export const fmtFach = (stufe) => (x) => (stufe === 'monat' ? fmtMonth(x) : fmtDay(x).slice(0, 6));

// Tageswerte mehrerer Reihen zu einer zusammenzählen.
export function addiere(maps) {
  const out = {};
  for (const m of maps) for (const d in m || {}) out[d] = (out[d] || 0) + m[d];
  return out;
}

// Säulen des gewählten Zeitraums, darüber die Summe des Vergleichs an derselben Stelle.
export function mitVergleich(zeilen, vglZeilen, fmtX) {
  if (!vglZeilen) return zeilen;
  return zeilen.map((z, i) => {
    const v = vglZeilen[i];
    return v ? { ...z, __vergleich: v.total, __vergleichX: v.x, __vergleichName: `Vergleich (${fmtX(v.x)})` } : z;
  });
}

function MonatsTabelle({ daten, ids, labels, cur }) {
  return (
    <div className="rollen">
      <table>
        <thead>
          <tr>
            <th>Monat</th>
            {ids.map((id) => <th key={id} className="zahl">{labels[id]}</th>)}
            <th className="zahl">Summe</th>
          </tr>
        </thead>
        <tbody>
          {[...daten].reverse().map((r) => (
            <tr key={r.month}>
              <td className="nowrap">{fmtMonth(r.month)}</td>
              {ids.map((id) => <td key={id} className="zahl">{fmtMoney(r[id], cur)}</td>)}
              <td className="zahl"><b>{fmtMoney(r.total, cur)}</b></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export default function Analyse({ s, onApp }) {
  const cur = s.baseCurrency;
  const z = useZeitraum(s);
  const { bereich: b, vgl, vglGilt } = z;
  const [sicht, setSicht] = useState('quelle');
  const [stufeWahl, setStufeWahl] = useState(null);
  const [monatsTabelle, setMonatsTabelle] = useState(false);

  const labels = Object.fromEntries(Object.values(s.bySource).map((x) => [x.id, x.label]));
  // Nur, was in die Summe zählt - sonst ergäbe der Stapel eine andere Zahl als die Kennzahl.
  const quellIds = SOURCE_ORDER.filter((id) => s.bySource[id]?.countsInTotal && s.bySource[id].hasDaily);
  const quellTage = useMemo(() => Object.fromEntries(quellIds.map((id) => [id, s.bySource[id].tage || {}])), [s, quellIds.join()]);
  const gesamtTage = useMemo(() => addiere(Object.values(quellTage)), [quellTage]);
  const apps = s.apps || [];

  // Was keiner App zugeordnet ist (AdSense sind Webseiten, RevenueCat ohne Projekt-Zuordnung), als eigene Reihe - so ergeben
  // die Apps zusammen mit ihr wieder genau die Summe.
  const ohneAppTage = useMemo(() => {
    const appSumme = addiere(apps.map((a) => a.tage));
    const out = {};
    for (const d in gesamtTage) { const r = runde(gesamtTage[d] - (appSumme[d] || 0)); if (r > 0.004) out[d] = r; }
    return out;
  }, [apps, gesamtTage]);

  const stufe = stufeWahl || stufeFuer(b);
  const fmtX = fmtFach(stufe);

  const ansicht = useMemo(() => {
    if (sicht === 'quelle') return { ids: quellIds, labels, farben: undefined, reihen: quellTage };
    const sortiert = apps.map((a) => ({ a, wert: summe(a.tage, b) })).filter((x) => x.wert > 0).sort((x, y) => y.wert - x.wert);
    const eigene = sortiert.length > MAX_APPS - 1 ? sortiert.slice(0, MAX_APPS - 1) : sortiert;
    const rest = sortiert.slice(eigene.length);
    const reihen = Object.fromEntries(eigene.map((x) => [x.a.key, x.a.tage]));
    const appLabels = Object.fromEntries(eigene.map((x) => [x.a.key, x.a.name]));
    const farben = Object.fromEntries(eigene.map((x, i) => [x.a.key, APP_FARBEN[i]]));
    if (rest.length) { reihen[REST] = addiere(rest.map((x) => x.a.tage)); appLabels[REST] = `Übrige (${rest.length})`; farben[REST] = APP_REST; }
    if (summe(ohneAppTage, b) > 0) { reihen[OHNE_APP] = ohneAppTage; appLabels[OHNE_APP] = 'Ohne App-Zuordnung'; farben[OHNE_APP] = '#3a4250'; }
    return { ids: Object.keys(reihen), labels: appLabels, farben, reihen };
  }, [sicht, apps, b.von, b.bis, quellTage, ohneAppTage]);

  const zeilen = useMemo(() => {
    const jetzt = gruppiere(ansicht.reihen, b, stufe);
    const davor = vgl && vglGilt ? gruppiere({ g: gesamtTage }, vgl, stufe) : null;
    return mitVergleich(jetzt, davor, fmtX);
  }, [ansicht, b.von, b.bis, vgl?.von, vgl?.bis, vglGilt, stufe]);

  if (!quellIds.length) {
    return <Leer titel="Noch keine Tageswerte" text="Sobald eine Quelle Tageswerte liefert, lässt sich hier jeder Zeitraum auswerten und vergleichen." />;
  }

  // Kennzahlen
  const kJ = kennzahlen(gesamtTage, b);
  const kV = vgl && vglGilt ? kennzahlen(gesamtTage, vgl) : null;
  const d = (j, v) => veraenderung(j, v, !!kV);
  const adJ = admobWerte(apps, b);
  // Impressionen gibt es erst, seit die App sie sammelt; davor wäre jeder Vergleich erfunden.
  const kzGilt = vgl && abgedeckt(vgl, datenAb(apps.map((a) => a.kz)));
  const adV = kzGilt ? admobWerte(apps, vgl) : null;

  // Veränderung je Quelle bzw. App
  const vZeilen = sicht === 'quelle'
    ? quellIds.map((id) => ({
      key: id, name: labels[id], farbe: farbe(id),
      jetzt: summe(quellTage[id], b), davor: vgl ? summe(quellTage[id], vgl) : null,
    }))
    : [
      ...apps.map((a) => {
        const aj = a.kz ? admobWerte([a], b) : null;
        const av = a.kz && kzGilt ? admobWerte([a], vgl) : null;
        return {
          key: a.key, name: a.name, icon: a.icon, farbe: farbe(a.sources[0]?.id),
          jetzt: summe(a.tage, b), davor: vgl ? summe(a.tage, vgl) : null,
          zerlegung: aj && av ? zerlegung({ e0: av.euro, i0: av.impressionen, e1: aj.euro, i1: aj.impressionen }) : null,
          onClick: onApp ? () => onApp(a.key) : undefined,
        };
      }),
      { key: OHNE_APP, name: 'Ohne App-Zuordnung', farbe: APP_REST, jetzt: summe(ohneAppTage, b), davor: vgl ? summe(ohneAppTage, vgl) : null },
    ];

  const wt = wochentage(gesamtTage, b);
  const monatsIds = quellIds;
  const monatsdaten = s.monthly.filter((m) => monatsIds.some((id) => m[id]) || m.total);

  return (
    <>
      <ZeitraumWahl z={z} />

      <div className="raster kpi">
        <Kachel label="Summe" wert={kJ.summe} cur={cur} delta={d(kJ.summe, kV?.summe)} davor={kV?.summe}
          fuss={kV ? `vorher ${fmtMoney(kV.summe, cur)}` : `${kJ.tage} Tage`} />
        <Kachel label="Ø pro Tag" wert={kJ.schnitt} cur={cur} delta={d(kJ.schnitt, kV?.schnitt)} davor={kV?.schnitt}
          fuss={kV ? `vorher ${fmtMoney(kV.schnitt, cur)}` : `an ${kJ.tageMitBetrag} von ${kJ.tage} Tagen Einnahmen`} />
        <Kachel label="Bester Tag" wert={kJ.besterTag?.wert ?? 0} cur={cur}
          fuss={kJ.besterTag ? fmtDay(kJ.besterTag.date) : 'keiner'} />
        {adJ && (
          <>
            <Kachel label="Impressionen" wert={fmtGanz(adJ.impressionen)} delta={adV ? veraenderung(adJ.impressionen, adV.impressionen, true) : null}
              fuss={adV ? `vorher ${fmtGanz(adV.impressionen)}` : 'AdMob, alle Apps'} />
            <Kachel label="eCPM" wert={adJ.ecpm != null ? fmtMoney(adJ.ecpm, cur) : '–'} delta={adV ? veraenderung(adJ.ecpm, adV.ecpm, true) : null}
              fuss={adV ? `vorher ${fmtMoney(adV.ecpm, cur)}` : 'je 1.000 Impressionen'}
              titel="Einnahmen je 1.000 angezeigte Anzeigen (AdMob)" />
            <Kachel label="Klickrate" wert={fmtProzent(adJ.ctr)} delta={adV ? veraenderung(adJ.ctr, adV.ctr, true) : null}
              fuss={adV ? `vorher ${fmtProzent(adV.ctr)}` : `${fmtGanz(adJ.klicks)} Klicks`} />
          </>
        )}
      </div>

      <div className="karte">
        <div className="karte-titel">
          <h2>Verlauf</h2>
          <div className="segment">
            <button className={sicht === 'quelle' ? 'active' : ''} onClick={() => setSicht('quelle')}>Nach Quelle</button>
            <button className={sicht === 'app' ? 'active' : ''} onClick={() => setSicht('app')}>Nach App</button>
          </div>
        </div>
        <div className="filter" style={{ marginBottom: 8 }}>
          <div className="segment klein">
            {STUFEN.map((st) => (
              <button key={st.id} className={stufe === st.id ? 'active' : ''} onClick={() => setStufeWahl(st.id)}>{st.t}</button>
            ))}
          </div>
          {vgl && vglGilt && <span className="hinweis klein vergleich-schluessel"><i /> Vergleich</span>}
        </div>
        <Legende ids={ansicht.ids} labels={ansicht.labels} farben={ansicht.farben} />
        <div className="chart">
          <StapelSaeulen daten={zeilen} xKey="x" ids={ansicht.ids} labels={ansicht.labels} farben={ansicht.farben} cur={cur}
            fmtLabel={fmtX} hoehe={250} vergleich={!!(vgl && vglGilt)} />
        </div>
        <p className="hinweis klein" style={{ marginTop: 8 }}>
          Tippe auf eine Säule für die Aufteilung.{stufe === 'woche' ? ' Eine Säule ist eine Woche ab Montag.' : ''}
        </p>
      </div>

      <div className="karte">
        <h2>{vgl && vglGilt ? 'Was hat sich verändert' : sicht === 'app' ? 'Nach App' : 'Nach Quelle'}</h2>
        <Veraenderung zeilen={vZeilen} cur={cur} vglGilt={!!(vgl && vglGilt)} mitVergleich={!!vgl} />
        {sicht === 'app' && apps.some((a) => a.kz) && vgl && vglGilt && (
          <p className="hinweis klein" style={{ marginTop: 10 }}>
            Bei AdMob-Apps zerlegt: „Anzeigen" ist, was mehr oder weniger Impressionen zum alten Preis ausmachen; „Preis je Anzeige" die Veränderung des eCPM. Zusammen ergeben beide die Veränderung.
          </p>
        )}
      </div>

      {kJ.tage >= 14 && (
        <div className="karte">
          <h2>Nach Wochentag <span className="zusatz">Ø je Tag</span></h2>
          <div className="chart">
            <StapelSaeulen daten={wt} xKey="tag" ids={['wert']} labels={{ wert: 'Ø' }} farben={{ wert: SERIE.admob }} cur={cur} fmtLabel={(t) => t} hoehe={150} />
          </div>
        </div>
      )}

      <div className="karte">
        <div className="karte-titel">
          <h2>Pro Monat</h2>
          <div className="segment">
            <button className={!monatsTabelle ? 'active' : ''} onClick={() => setMonatsTabelle(false)}>Diagramm</button>
            <button className={monatsTabelle ? 'active' : ''} onClick={() => setMonatsTabelle(true)}>Tabelle</button>
          </div>
        </div>
        <Legende ids={monatsIds} labels={labels} />
        {monatsTabelle
          ? <MonatsTabelle daten={monatsdaten} ids={monatsIds} labels={labels} cur={cur} />
          : <div className="chart"><StapelSaeulen daten={monatsdaten} xKey="month" ids={monatsIds} labels={labels} cur={cur} fmtLabel={fmtMonth} hoehe={230} /></div>}
      </div>

      <p className="hinweis klein">
        Gezählt wird, was auch in die Gesamtsumme geht: {quellIds.map((id) => labels[id]).join(', ')}. Voreinstellungen enden am letzten abgeschlossenen Tag
        ({fmtDay(z.letzterTag)}), weil die Quellen mit 1–2 Tagen Verzug melden. Impressionen und eCPM gibt es nur von AdMob und erst, seit die App sie sammelt.
      </p>
    </>
  );
}

