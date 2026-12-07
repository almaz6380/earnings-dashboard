import React from 'react';
import { fmtMoney, fmtProzent } from './format.js';
import { Delta, Punkt } from './components.jsx';
import AppIcon from './AppIcon.jsx';
import { runde } from './kennzahlen.js';
import { veraenderung } from './analyse.js';

// „Was hat sich verändert": je Zeile der Betrag jetzt, die Veränderung und der Anteil am
// Ganzen, sortiert nach der Größe der Veränderung in Euro - so steht oben, was den
// Unterschied wirklich ausmacht, nicht die Zeile mit dem größten Prozentsprung auf Cent-Basis.
//
// zeilen: [{ key, name, farbe?, icon?, jetzt, davor, zerlegung?, onClick? }]
export default function Veraenderung({ zeilen, cur, vglGilt, mitVergleich }) {
  const gesamt = zeilen.reduce((a, z) => a + z.jetzt, 0);
  const liste = zeilen
    .filter((z) => z.jetzt > 0 || (vglGilt && z.davor > 0))
    .map((z) => ({ ...z, diff: vglGilt && z.davor != null ? runde(z.jetzt - z.davor) : null }))
    .sort((a, b) => (mitVergleich && vglGilt ? Math.abs(b.diff) - Math.abs(a.diff) : 0) || b.jetzt - a.jetzt);
  if (!liste.length) return <p className="hinweis">In diesem Zeitraum gibt es keine Einnahmen.</p>;
  return (
    <div className="vr">
      {liste.map((z) => (
        <div key={z.key} className={`vr-zeile${z.onClick ? ' klickbar' : ''}`} onClick={z.onClick}
          role={z.onClick ? 'button' : undefined} tabIndex={z.onClick ? 0 : undefined}
          onKeyDown={z.onClick ? (e) => { if (e.key === 'Enter') z.onClick(); } : undefined}>
          {z.icon !== undefined
            ? <AppIcon src={z.icon} name={z.name} color={z.farbe} size={30} />
            : <span className="vr-punkt"><Punkt farbe={z.farbe} gross /></span>}
          <div className="vr-mitte">
            <div className="vr-name">{z.name}</div>
            <div className="vr-sub">
              {gesamt > 0 && <span>{fmtProzent(z.jetzt / gesamt, 0)} Anteil</span>}
              {mitVergleich && vglGilt && <span>vorher {fmtMoney(z.davor, cur)}</span>}
            </div>
            {z.zerlegung && (z.zerlegung.menge || z.zerlegung.preis) ? (
              <div className="vr-sub vr-grund">
                <span>{z.zerlegung.menge >= 0 ? 'mehr' : 'weniger'} Anzeigen {vorzeichen(z.zerlegung.menge, cur)}</span>
                <span>Preis je Anzeige {vorzeichen(z.zerlegung.preis, cur)}</span>
              </div>
            ) : null}
          </div>
          <div className="vr-rechts">
            <b>{fmtMoney(z.jetzt, cur)}</b>
            {mitVergleich && vglGilt && (
              <span className="vr-diff">
                {vorzeichen(z.diff, cur)} <Delta wert={veraenderung(z.jetzt, z.davor, vglGilt)} davor={z.davor} cur={cur} />
              </span>
            )}
          </div>
          {z.onClick && <span className="vr-pfeil" aria-hidden>›</span>}
        </div>
      ))}
    </div>
  );
}

export const vorzeichen = (v, cur) => `${v > 0 ? '+' : v < 0 ? '−' : '±'}${fmtMoney(Math.abs(v || 0), cur)}`;
