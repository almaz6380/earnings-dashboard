import React, { useState } from 'react';
import { fmtDay } from './format.js';
import { VOREINSTELLUNGEN, VERGLEICHE, zeitraum, vergleich, tagPlus, abgedeckt, datenAb } from './analyse.js';

// Gewählter Zeitraum und Vergleich, gemeinsam für „Analyse" und die App-Detailseite.
// Liegt auf Modulebene, damit der Wechsel zwischen beiden die Wahl nicht vergisst.
let gemerkt = null;

export function useZeitraum(s) {
  const heute = s.todayDate || new Date().toISOString().slice(0, 10);
  const letzterTag = s.lastDayDate || tagPlus(heute, -1);
  const [w, setW] = useState(() => gemerkt || {
    preset: 'd30', von: tagPlus(letzterTag, -29), bis: letzterTag,
    art: 'vorperiode', vVon: tagPlus(letzterTag, -394), vBis: tagPlus(letzterTag, -365),
  });
  const setze = (teil) => setW((alt) => (gemerkt = { ...alt, ...teil }));
  const bereich = zeitraum(w.preset, { letzterTag, von: w.von, bis: w.bis });
  const vgl = vergleich(w.art, bereich, { von: w.vVon, bis: w.vBis });
  // Frühester aufgezeichneter Tag über alle zählenden Quellen: Davor gibt es keinen Vergleich.
  const ab = datenAb(Object.values(s.bySource || {}).filter((q) => q.countsInTotal).map((q) => q.tage));
  return { w, setze, heute, letzterTag, bereich, vgl, vglGilt: abgedeckt(vgl, ab), ab };
}

export const spanneText = (b) => (b.von === b.bis ? fmtDay(b.von) : `${fmtDay(b.von).slice(0, 6)} – ${fmtDay(b.bis)}`);

export default function ZeitraumWahl({ z }) {
  const { w, setze, heute, bereich, vgl, vglGilt, ab } = z;
  return (
    <div className="zeitwahl">
      {/* Acht Reiter passen auf keinem Telefon - es wird gewischt statt umgebrochen. */}
      <div className="segment wischen">
        {VOREINSTELLUNGEN.map((p) => (
          <button key={p.id} className={w.preset === p.id ? 'active' : ''}
            onClick={() => setze(p.id === 'individuell' ? { preset: p.id, von: bereich.von, bis: bereich.bis } : { preset: p.id })}>{p.t}</button>
        ))}
      </div>
      {w.preset === 'individuell' && (
        <div className="zeitwahl-felder">
          <label>von <input type="date" value={w.von} max={heute} onChange={(e) => e.target.value && setze({ von: e.target.value })} /></label>
          <label>bis <input type="date" value={w.bis} max={heute} onChange={(e) => e.target.value && setze({ bis: e.target.value })} /></label>
        </div>
      )}
      <div className="zeitwahl-vergleich">
        <span className="hinweis klein">Vergleich</span>
        <div className="segment wischen">
          {VERGLEICHE.map((v) => (
            <button key={v.id} className={w.art === v.id ? 'active' : ''} onClick={() => setze({ art: v.id })}>{v.t}</button>
          ))}
        </div>
      </div>
      {w.art === 'eigen' && (
        <div className="zeitwahl-felder">
          <label>von <input type="date" value={w.vVon} max={heute} onChange={(e) => e.target.value && setze({ vVon: e.target.value })} /></label>
          <label>bis <input type="date" value={w.vBis} max={heute} onChange={(e) => e.target.value && setze({ vBis: e.target.value })} /></label>
        </div>
      )}
      <p className="hinweis klein zeitwahl-text">
        <b>{spanneText(bereich)}</b>
        {vgl && <> gegen {spanneText(vgl)}</>}
        {vgl && !vglGilt && <> · <span style={{ color: 'var(--warnung)' }}>Vergleich unvollständig, Aufzeichnung beginnt {ab ? fmtDay(ab) : 'erst'}</span></>}
      </p>
    </div>
  );
}
