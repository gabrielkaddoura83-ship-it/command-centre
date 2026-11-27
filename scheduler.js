// Command Centre scheduler. Pure functions, shared by the browser app and sync/sync.mjs.
// All times are epoch ms; day boundaries use the device's local time zone (Europe/London).

export const DEFAULT_CONFIG = {
  bufferMin: 15,
  catchup: {
    defaultMinutes: 60,
    maxPerDay: 3,
    clearWithinDays: 7,       // weekend is used only if the backlog can't clear in this many days
    horizonDays: 21,
    // Slot tiers in order of preference. days: 0=Sun..6=Sat. times are minutes after midnight.
    tiers: [
      { name: 'weekday core', days: [1, 2, 3, 4, 5], from: 9 * 60, to: 15 * 60 },
      { name: 'weekday late', days: [1, 2, 3, 4, 5], from: 15 * 60, to: 18 * 60 },
      { name: 'weekend', days: [0, 6], from: 10 * 60, to: 13 * 60 },
    ],
  },
  gym: {
    perWeek: 5,
    minutes: 90,
    from: 17 * 60,            // earliest start
    to: 20 * 60 + 30,         // latest end
    maxConsecutive: 2,
  },
};

const toMin = hhmm => { const [h, m] = hhmm.split(':').map(Number); return h * 60 + m; };

/** Build the planner config from the user's saved settings (shared by web app and laptop sync). */
export function configFromSettings(s = {}) {
  const cfg = JSON.parse(JSON.stringify(DEFAULT_CONFIG)); // structuredClone is missing on older iOS Safari
  if (s.gymPerWeek != null) cfg.gym.perWeek = +s.gymPerWeek;
  if (s.gymFrom) cfg.gym.from = toMin(s.gymFrom);
  if (s.gymTo) cfg.gym.to = toMin(s.gymTo);
  if (s.studyFrom) cfg.catchup.tiers[0].from = toMin(s.studyFrom);
  if (s.studyTo) { cfg.catchup.tiers[0].to = toMin(s.studyTo); cfg.catchup.tiers[1].from = toMin(s.studyTo); }
  if (s.weekend === false) cfg.catchup.tiers = cfg.catchup.tiers.filter(t => t.name !== 'weekend');
  return cfg;
}

const MIN = 60_000;
const DAY = 86_400_000;

export function startOfDay(ms) {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}
export function addDays(ms, n) {
  const d = new Date(ms);
  d.setDate(d.getDate() + n);
  return d.getTime();
}
function atMinutes(dayMs, minutes) {
  const d = new Date(dayMs);
  d.setHours(0, minutes, 0, 0);
  return d.getTime();
}
export function startOfWeek(ms) {            // Monday 00:00
  const day = startOfDay(ms);
  const dow = new Date(day).getDay();
  return addDays(day, -((dow + 6) % 7));
}
function dayKey(ms) {
  const d = new Date(ms);
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
}
function ceilTo15(ms) {
  return Math.ceil(ms / (15 * MIN)) * 15 * MIN;
}
const overlaps = (a, b) => a.start < b.end && b.start < a.end;

function freeAt(busy, slot, bufferMs) {
  return !busy.some(b => slot.start < b.end + bufferMs && b.start - bufferMs < slot.end);
}

// Earliest slot of `durMs` in [from,to] on `dayMs` not clashing with busy (with buffer), starting >= notBefore.
function earliestSlot(dayMs, fromMin, toMin, durMs, busy, bufferMs, notBefore) {
  const lo = Math.max(atMinutes(dayMs, fromMin), ceilTo15(notBefore));
  const hi = atMinutes(dayMs, toMin);
  for (let t = lo; t + durMs <= hi; t += 15 * MIN) {
    const slot = { start: t, end: t + durMs };
    if (freeAt(busy, slot, bufferMs)) return slot;
  }
  return null;
}

/**
 * plan({events, items, now, config}) -> actions
 *  events: [{id, kind:'fixed'|'catchup'|'gym', start, end, ccId?, pinned?, done?}]
 *    'fixed' = anything not owned by the Command Centre (uni timetable, Google, Blackboard, user events).
 *  items:  catch-up queue [{id, title, release:'YYYY-MM-DD', minutes?, done}]
 *  actions: [{op:'create'|'move', kind, ccId?, eventId?, start, end, reason}]
 */
export function plan({ events, items, now, config = DEFAULT_CONFIG }) {
  const cfg = { ...DEFAULT_CONFIG, ...config,
    catchup: { ...DEFAULT_CONFIG.catchup, ...(config.catchup || {}) },
    gym: { ...DEFAULT_CONFIG.gym, ...(config.gym || {}) } };
  const bufferMs = cfg.bufferMin * MIN;
  const actions = [];

  const fixed = events.filter(e => e.kind === 'fixed');
  const clashesFixed = e => fixed.some(f => overlaps(f, e));
  // A Command Centre block is kept if it is pinned, or in the future without a clash with fixed events.
  const keep = e => e.pinned || (e.end > now && !clashesFixed(e)) || e.end <= now;

  // ---------- Gym ----------
  const gymEvents = events.filter(e => e.kind === 'gym');
  const keptGym = gymEvents.filter(e => keep(e));
  const movedGym = gymEvents.filter(e => !keep(e));
  const busy = [...fixed, ...keptGym, ...events.filter(e => e.kind === 'catchup' && keep(e) && !e.done && e.end > now)];

  const gymDays = new Set(keptGym.map(e => dayKey(e.start)));
  const weekStart = startOfWeek(now);
  const pendingMoves = [...movedGym];
  for (let w = 0; w < 2; w++) {
    const ws = addDays(weekStart, 7 * w);
    const we = addDays(ws, 7);
    let count = keptGym.filter(e => e.start >= ws && e.start < we).length
      + actions.filter(a => a.kind === 'gym' && a.start >= ws && a.start < we).length;
    const days = [...Array(7)].map((_, i) => addDays(ws, i)).filter(d => addDays(d, 1) > now);
    const isGymDay = d => gymDays.has(dayKey(d));
    const streakIfAdded = d => {
      let run = 1;
      for (let k = 1; isGymDay(addDays(d, -k)); k++) run++;
      for (let k = 1; isGymDay(addDays(d, k)); k++) run++;
      return run;
    };
    while (count < cfg.gym.perWeek) {
      const candidates = days.filter(d => !isGymDay(d));
      // Prefer days that respect the rest rule, then earliest.
      // Rest rule is hard: better one session short than three days in a row.
      const ordered = candidates.filter(d => streakIfAdded(d) <= cfg.gym.maxConsecutive);
      let placed = null;
      for (const d of ordered) {
        const slot = earliestSlot(d, cfg.gym.from, cfg.gym.to, cfg.gym.minutes * MIN, busy, bufferMs, now);
        if (slot) { placed = slot; break; }
      }
      if (!placed) break;
      const mv = pendingMoves.shift();
      actions.push(mv
        ? { op: 'move', kind: 'gym', eventId: mv.id, ...placed, reason: 'Clashed with a fixed event' }
        : { op: 'create', kind: 'gym', ...placed, reason: 'Weekly gym target' });
      busy.push(placed);
      gymDays.add(dayKey(placed.start));
      count++;
    }
  }

  // ---------- Catch-up ----------
  const cc = cfg.catchup;
  const byItem = new Map();
  for (const e of events.filter(e => e.kind === 'catchup')) {
    if (!byItem.has(e.ccId)) byItem.set(e.ccId, []);
    byItem.get(e.ccId).push(e);
  }
  const perDay = new Map();
  const bump = ms => perDay.set(dayKey(ms), (perDay.get(dayKey(ms)) || 0) + 1);
  const todo = [];
  for (const item of items.filter(i => !i.done)) {
    const evs = byItem.get(item.id) || [];
    const future = evs.find(e => e.end > now && keep(e));
    if (future) { bump(future.start); continue; }
    const stale = evs.find(e => !e.pinned || e.end <= now);
    todo.push({ item, stale });
  }
  todo.sort((a, b) => (a.item.release || '').localeCompare(b.item.release || '') || a.item.id.localeCompare(b.item.id));

  const startDay = startOfDay(now);
  for (const { item, stale } of todo) {
    const durMs = (item.minutes || cc.defaultMinutes) * MIN;
    const findIn = (tier, fromDay, toDay) => {
      for (let i = fromDay; i < toDay; i++) {
        const d = addDays(startDay, i);
        if (!tier.days.includes(new Date(d).getDay())) continue;
        if ((perDay.get(dayKey(d)) || 0) >= cc.maxPerDay) continue;
        const slot = earliestSlot(d, tier.from, tier.to, durMs, busy, bufferMs, now);
        if (slot) return slot;
      }
      return null;
    };
    let slot = null;
    // Within the clear-by window, try tiers in preference order; then fall back to the full horizon.
    for (const tier of cc.tiers) { slot = findIn(tier, 0, cc.clearWithinDays); if (slot) break; }
    if (!slot) for (const tier of cc.tiers) { slot = findIn(tier, cc.clearWithinDays, cc.horizonDays); if (slot) break; }
    if (!slot) continue;
    busy.push(slot);
    bump(slot.start);
    actions.push(stale
      ? { op: 'move', kind: 'catchup', ccId: item.id, eventId: stale.id, ...slot,
          reason: stale.end <= now ? 'Missed, refitted' : 'Clashed with a fixed event' }
      : { op: 'create', kind: 'catchup', ccId: item.id, ...slot, reason: 'New in catch-up queue' });
  }
  return actions;
}

// Apply actions to an event list (used by tests and for optimistic UI updates).
export function applyActions(events, actions) {
  const out = events.map(e => ({ ...e }));
  let n = 0;
  for (const a of actions) {
    if (a.op === 'move') {
      const e = out.find(x => x.id === a.eventId);
      if (e) { e.start = a.start; e.end = a.end; }
    } else {
      out.push({ id: `new-${a.kind}-${n++}`, kind: a.kind, ccId: a.ccId, start: a.start, end: a.end });
    }
  }
  return out;
}
