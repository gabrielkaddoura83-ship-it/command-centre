// Example data for demo mode (no Google account connected). Times are relative to the current week.
import { startOfWeek, addDays } from './scheduler.js';

const at = (day, h, m = 0) => { const d = new Date(day); d.setHours(h, m, 0, 0); return d.getTime(); };

export function mockData(now = Date.now()) {
  const mon = startOfWeek(now);
  const d = i => addDays(mon, i);
  let n = 0;
  const ev = (kind, title, day, h1, m1, h2, m2, extra = {}) =>
    ({ id: `m${n++}`, kind, title, start: at(day, h1, m1), end: at(day, h2, m2), ...extra });
  const allDay = (kind, title, day, extra = {}) =>
    ({ id: `m${n++}`, kind, title, start: at(day, 0), end: at(addDays(day, 1), 0), allDay: true, ...extra });

  const events = [];
  for (const w of [0, 1]) {
    const o = 7 * w;
    events.push(
      ev('uni', 'Control', d(o + 0), 9, 0, 10, 0, { location: 'E005' }),
      ev('uni', 'Electric networks', d(o + 0), 12, 0, 13, 0, { location: 'TLC042' }),
      ev('uni', 'Turbomachinery', d(o + 0), 15, 0, 16, 0, { location: 'E101' }),
      ev('uni', 'Static Systems', d(o + 1), 10, 0, 11, 0, { location: 'E240' }),
      ev('uni', 'Signal processing', d(o + 1), 14, 0, 15, 0, { location: 'CG93' }),
      ev('uni', 'Materials A', d(o + 2), 9, 0, 10, 0, { location: 'E005' }),
      ev('uni', 'Nuclear', d(o + 2), 11, 0, 12, 0, { location: 'E101' }),
      ev('uni', 'DC machines', d(o + 4), 10, 0, 11, 0, { location: 'TLC042' }),
      ev('uni', 'Dynamic Systems', d(o + 4), 12, 0, 13, 0, { location: 'E240' }),
      ev('uni', 'Materials A', d(o + 4), 14, 0, 15, 0, { location: 'E005' }),
    );
  }
  events.push(
    ev('google', 'L3 team meeting', d(3), 13, 0, 14, 0, { location: 'Teams' }),
    ev('google', 'Dinner with family', d(5), 18, 30, 20, 30),
    allDay('deadline', 'Dynamic Systems coursework', d(10)),
    allDay('deadline', 'L3 design report', d(17)),
    allDay('admin', 'EN125 MOT due', d(12)),
    // One catch-up block that was missed yesterday, one done, one pinned for later.
    ev('catchup', 'Catch-up · EN L7', addDays(now, -1), 10, 0, 11, 0, { ccId: 'EN L7' }),
    ev('catchup', 'Catch-up · MatA L12', addDays(now, -2), 13, 15, 14, 15, { ccId: 'MatA L12', done: true }),
    ev('gym', 'Gym', addDays(now, -1), 17, 30, 19, 0),
  );

  const queue = [
    ['MatA L12', 'Non-ferrous alloys', '2026-11-13', true],
    ['EN L7', 'Cables, balancing and frequency control', '2026-11-16'],
    ['SS L7', 'Continuum strain-displacement and Jacobian', '2026-11-17'],
    ['SP L7', 'Fourier transform worked examples', '2026-11-17'],
    ['MatA L13', 'Problem class', '2026-11-18'],
    ['Nuc L7', 'Enrichment, moderators and reactor layout', '2026-11-18'],
    ['DS L7', 'Hilber-Hughes-Taylor method', '2026-11-20'],
    ['Control L8', 'Compensator design', '2026-11-23'],
    ['EN L8', 'Storage, fault ride-through, cost of generation', '2026-11-23'],
    ['TM L8', 'Total and static efficiency', '2026-11-23'],
  ].map(([id, title, release, done]) => ({ id, title, release, minutes: 60, done: !!done }));

  const store = {
    queue,
    jobs: [
      { co: 'Example Offshore Wind Ltd', role: 'Graduate Field Engineer', status: 'todo', next: 'Closes in 9 days', example: true },
      { co: 'Example Marine Services', role: 'SOV Technician Graduate', status: 'applied', next: 'Applied 18 Nov', example: true },
      { co: 'Example Energy plc', role: 'Engineering Graduate Scheme', status: 'interview', next: 'Video interview Thu', example: true },
    ],
    admin: [
      { title: 'Insurance renewal (EN125)', due: addDays(mon, 26), example: true },
      { title: 'CBT certificate expires', due: addDays(mon, 160), example: true },
      { title: 'A2: shortlist training schools', due: null, example: true },
    ],
    settings: {},
  };
  return { events, store };
}
