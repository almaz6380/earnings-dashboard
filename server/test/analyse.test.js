import test from 'node:test';
import assert from 'node:assert/strict';
import {
  zeitraum, vergleich, datenAb, abgedeckt, gruppiere, stufeFuer, kennzahlen, admobWerte, zerlegung, wochentage, summe, vervollstaendige,
} from '../../client/src/analyse.js';

test('Voreinstellungen enden am letzten abgeschlossenen Tag', () => {
  const o = { letzterTag: '2026-12-06' };
  assert.deepEqual(zeitraum('d7', o), { von: '2026-11-30', bis: '2026-12-06' });
  assert.deepEqual(zeitraum('monat', o), { von: '2026-12-01', bis: '2026-12-06' });
  assert.deepEqual(zeitraum('vormonat', o), { von: '2026-11-01', bis: '2026-11-30' });
  assert.deepEqual(zeitraum('jahr', o), { von: '2026-01-01', bis: '2026-12-06' });
  // Vertauschte Eingabe wird gedreht statt leer.
  assert.deepEqual(zeitraum('individuell', { ...o, von: '2026-10-10', bis: '2026-10-01' }), { von: '2026-10-01', bis: '2026-10-10' });
});

test('Vergleich: Kalendermonate, laufender Monat, gleich lang davor, Vorjahr', () => {
  // Ganzer Monat gegen ganzen Vormonat, auch bei verschiedener Länge.
  assert.deepEqual(vergleich('vorperiode', { von: '2026-03-01', bis: '2026-03-31' }), { von: '2026-02-01', bis: '2026-02-28' });
  // Laufender Monat gegen denselben Abschnitt - wie die Kachel „Monat".
  assert.deepEqual(vergleich('vorperiode', { von: '2026-12-01', bis: '2026-12-06' }), { von: '2026-11-01', bis: '2026-11-06' });
  assert.deepEqual(vergleich('vorperiode', { von: '2026-03-01', bis: '2026-03-30' }), { von: '2026-02-01', bis: '2026-02-28' });
  assert.deepEqual(vergleich('vorperiode', { von: '2026-11-07', bis: '2026-12-06' }), { von: '2026-10-08', bis: '2026-11-06' });
  assert.deepEqual(vergleich('vorjahr', { von: '2028-02-01', bis: '2028-02-29' }), { von: '2027-02-01', bis: '2027-02-28' });
  assert.equal(vergleich('keiner', { von: '2026-12-01', bis: '2026-12-06' }), null);
  assert.deepEqual(vergleich('eigen', { von: '2026-12-01', bis: '2026-12-06' }, { von: '2026-06-09', bis: '2026-06-01' }), { von: '2026-06-01', bis: '2026-06-09' });
});

test('Vor Beginn der Aufzeichnung gibt es keinen Vergleich', () => {
  const ab = datenAb([{ '2026-09-03': 1 }, { '2026-08-20': 2 }]);
  assert.equal(ab, '2026-08-20');
  assert.equal(abgedeckt({ von: '2026-08-20', bis: '2026-08-30' }, ab), true);
  assert.equal(abgedeckt({ von: '2025-12-01', bis: '2025-12-06' }, ab), false);
});

test('Gruppieren nach Woche und Monat, leere Fächer bleiben stehen', () => {
  const b = { von: '2026-11-30', bis: '2026-12-13' };
  const z = gruppiere({ admob: { '2026-11-30': 1, '2026-12-06': 2, '2026-12-07': 4 }, adsense: {} }, b, 'woche');
  assert.deepEqual(z, [
    { x: '2026-11-30', admob: 3, adsense: 0, total: 3 },
    { x: '2026-12-07', admob: 4, adsense: 0, total: 4 },
  ]);
  assert.equal(gruppiere({ a: {} }, { von: '2026-01-15', bis: '2026-03-02' }, 'monat').length, 3);
  assert.equal(stufeFuer({ von: '2026-01-01', bis: '2026-01-31' }), 'tag');
  assert.equal(stufeFuer({ von: '2026-01-01', bis: '2026-04-30' }), 'woche');
  assert.equal(stufeFuer({ von: '2025-12-07', bis: '2026-12-06' }), 'monat');
});

test('Kennzahlen und Wochentage zählen Tage ohne Betrag mit', () => {
  const b = { von: '2026-11-30', bis: '2026-12-06' }; // Montag bis Sonntag
  const tage = { '2026-11-30': 2, '2026-12-02': 5, '2026-12-10': 99 };
  const k = kennzahlen(tage, b);
  assert.equal(k.summe, 7);
  assert.equal(k.schnitt, 1);
  assert.deepEqual(k.besterTag, { date: '2026-12-02', wert: 5 });
  assert.equal(k.tageMitBetrag, 2);
  assert.equal(summe(tage, b), 7);
  const w = wochentage(tage, b);
  assert.deepEqual(w.map((x) => x.wert), [2, 0, 5, 0, 0, 0, 0]);
});

test('eCPM nur über Tage mit Impressionen, Zerlegung ergibt genau die Veränderung', () => {
  const apps = [{ tage: { '2026-12-01': 3, '2026-11-01': 50 }, sources: [{ id: 'admob', tage: { '2026-12-01': 3, '2026-11-01': 50 } }], kz: { '2026-12-01': [1500, 15] } }];
  const w = admobWerte(apps, { von: '2026-11-01', bis: '2026-12-06' });
  assert.equal(w.impressionen, 1500);
  assert.equal(w.ecpm, 2);
  assert.equal(w.ctr, 0.01);
  assert.equal(admobWerte([{ tage: {} }], { von: '2026-11-01', bis: '2026-12-06' }), null);
  const z = zerlegung({ e0: 10, i0: 5000, e1: 18, i1: 6000 });
  assert.equal(Math.round((z.menge + z.preis) * 100) / 100, 8);
  assert.equal(z.menge, 2);
  assert.equal(zerlegung({ e0: 0, i0: 0, e1: 1, i1: 10 }), null);
});

test('Einzelne Quelle einer App bekommt die Tageswerte der App', () => {
  const s = vervollstaendige({ apps: [{ tage: { '2026-12-01': 1 }, sources: [{ id: 'admob' }] }] });
  assert.deepEqual(s.apps[0].sources[0].tage, { '2026-12-01': 1 });
});
