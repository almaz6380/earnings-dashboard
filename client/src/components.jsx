import React from 'react';
import { Icon } from './icons.jsx';
import { fmtMoney, fmtDay } from './format.js';
import { SERIE } from './theme.js';

// Veränderung. Die Richtung trägt der Pfeil und das Vorzeichen, nie die Farbe allein.
export function Delta({ wert, gross, fuss, davor, cur }) {
  if (wert == null) return null;
  const prozent = wert * 100;
  const gerundet = Math.round(prozent);
  const richtung = gerundet > 0 ? 'hoch' : gerundet < 0 ? 'runter' : 'neutral';
  const Pfeil = richtung === 'hoch' ? Icon.hoch : richtung === 'runter' ? Icon.runter : null;
  // Sehr kleine Vorwerte lassen den Prozentwert explodieren; ab 999 % sagt die Zahl nichts
  // mehr. Dann den Vorwert selbst nennen: „vorher 0,06 €" erklärt, was „+4.677 %" verschleiert.
  const text = Math.abs(gerundet) > 999
    ? (davor != null ? `vorher ${fmtMoney(davor, cur)}` : `${gerundet > 0 ? '>+' : '<−'}999 %`)
    : `${gerundet > 0 ? '+' : gerundet < 0 ? '−' : '±'}${Math.abs(gerundet)} %`;
  return (
    <span className={`delta ${richtung}${gross ? ' gross' : ''}`} title={fuss}>
      {Pfeil && <Pfeil />}{text}
    </span>
  );
}

// Kennzahl-Kachel: Label, Wert, optional Veränderung und eine Fußzeile, die den Vergleich benennt.
export function Kachel({ label, wert, cur, delta, davor, fuss, titel, stellen = 2, klasse }) {
  return (
    <div className={`kachel${klasse ? ` ${klasse}` : ''}`} title={titel}>
      <div className="label">{label}</div>
      <div className="wert">{typeof wert === 'number' ? fmtMoney(wert, cur, stellen) : wert}</div>
      <div className="fuss">
        {delta != null && <Delta wert={delta} davor={davor} cur={cur} fuss={titel} />}
        <span>{fuss}</span>
      </div>
    </div>
  );
}

export function Punkt({ farbe, gross }) {
  return <span className={`punkt${gross ? ' gross' : ''}`} style={{ background: farbe }} />;
}

export function Fehlerzeile({ children }) {
  return <div className="fehler"><Icon.warnung />{children}</div>;
}

export function Warnzeile({ children }) {
  return <div className="warn"><Icon.warnung />{children}</div>;
}

export function Leer({ titel, text, knopf }) {
  return (
    <div className="karte leer">
      <h2>{titel}</h2>
      <p>{text}</p>
      {knopf}
    </div>
  );
}

// Teil-vom-Ganzen als ein Balken: 2px Abstand zwischen den Segmenten, runde Außenenden.
// Die Werte stehen in der Legende darunter, nicht im Balken - dort passen sie nicht.
export function AnteilsBalken({ teile, cur }) {
  const gesamt = teile.reduce((a, t) => a + t.wert, 0);
  if (!(gesamt > 0)) return null;
  return (
    <>
      <div className="anteil">
        {teile.filter((t) => t.wert > 0).map((t) => (
          <div key={t.id} className="anteil-seg" style={{ flexGrow: t.wert, background: t.farbe }}
            title={`${t.name}: ${fmtMoney(t.wert, cur)}`} />
        ))}
      </div>
      <div className="anteil-legende">
        {teile.filter((t) => t.wert > 0).map((t) => (
          <span key={t.id}>
            <Punkt farbe={t.farbe} />
            {t.name}
            <b>{fmtMoney(t.wert, cur)}</b>
            <i>{Math.round((t.wert / gesamt) * 100)} %</i>
          </span>
        ))}
      </div>
    </>
  );
}

// Was Google bis zur nächsten Auszahlung schuldet, und woraus es besteht. Google meldet nur
// eine Zahl; ohne Aufteilung war nicht zu erkennen, dass AdMob über dasselbe AdSense-Konto
// auszahlt und wie viel davon Apps und wie viel Webseiten sind.
export function AuszahlungsKachel({ g, cur }) {
  const { wert, offen, laufend, von, nach = {}, heute = 0, schwelle, herkunft } = g;
  const geld = (v) => fmtMoney(v, cur);
  const anteil = (v) => (schwelle ? `${Math.min(100, (v / schwelle) * 100)}%` : '0%');
  const fehlt = schwelle ? Math.max(0, schwelle - wert) : null;
  return (
    <div className="kachel seit" title="AdMob und AdSense zahlen über dasselbe AdSense-Konto aus.">
      <div className="seit-kopf">
        <div className="label">Seit Auszahlung</div>
        <div className="wert">{geld(wert)}</div>
      </div>
      {schwelle && (
        <>
          <div className="seit-balken" role="img" aria-label={`${Math.round((wert / schwelle) * 100)} % von ${geld(schwelle)}`}>
            <div className="gebucht" style={{ width: anteil(offen) }} />
            <div className="laufend" style={{ width: anteil(Math.min(laufend, Math.max(0, schwelle - offen))) }} />
          </div>
          <div className="seit-fuss">
            {Math.min(100, Math.round((wert / schwelle) * 100))} % von {geld(schwelle)}
            {fehlt > 0 ? ` · noch ${geld(fehlt)} bis zur Auszahlung` : ' · wird mit der nächsten Abrechnung ausgezahlt'}
          </div>
        </>
      )}

      <div className="seit-zeile">
        <span><i className="seit-marke gebucht" />Bei Google gutgeschrieben</span><b>{geld(offen)}</b>
      </div>
      {herkunft && offen > 0 && (
        <div className="seit-teile">
          <Teil farbe={SERIE.admob} name="Apps" wert={`≈ ${geld(herkunft.admob)}`} />
          <Teil farbe={SERIE.adsense} name="Webseiten" wert={`≈ ${geld(herkunft.adsense)}`} />
          {herkunft.unbekannt > 0 && <Teil name="vor der Aufzeichnung" wert={geld(herkunft.unbekannt)} />}
          <span className="geschaetzt">geschätzt aus den Monaten davor</span>
        </div>
      )}

      <div className="seit-zeile">
        <span><i className="seit-marke laufend" />Seit {fmtDay(von).slice(0, 6)}, noch nicht gebucht</span><b>{geld(laufend)}</b>
      </div>
      <div className="seit-teile">
        <Teil farbe={SERIE.admob} name="Apps" wert={geld(nach.admob || 0)} />
        <Teil farbe={SERIE.adsense} name="Webseiten" wert={geld(nach.adsense || 0)} />
        {heute > 0 && <span>davon heute {geld(heute)}</span>}
      </div>
    </div>
  );
}

function Teil({ farbe, name, wert }) {
  return (
    <span>
      {farbe ? <Punkt farbe={farbe} /> : <span className="punkt" style={{ background: 'var(--ink3)' }} />}
      {name} {wert}
    </span>
  );
}
