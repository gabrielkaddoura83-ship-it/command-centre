import { plan, startOfDay, startOfWeek, addDays, configFromSettings } from './scheduler.js';
import { getForecast, rideVerdict } from './weather.js';
import { mockData } from './mock.js';
import * as G from './gcal.js';
import { loadStore, saveStore } from './store.js';

const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtT = ms => new Date(ms).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
const fmtD = (ms, o = { weekday: 'short', day: 'numeric', month: 'short' }) => new Date(ms).toLocaleDateString('en-GB', o);
const sameDay = (a, b) => startOfDay(a) === startOfDay(b);
const KIND_LABEL = { uni: 'Uni', google: 'Personal', deadline: 'Deadline', admin: 'Admin', catchup: 'Catch-up', gym: 'Gym' };

const state = {
  demo: !G.enabled() || !G.hasSession(),
  events: [], store: null, calendars: [], cc: {}, calKinds: {},
  weekOffset: 0, forecast: null, moves: [], tab: 'today',
};

// ---------------- Settings ----------------
function lsGet(k, d) { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } }
function lsSet(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} }

const schedConfig = () => configFromSettings(state.store?.settings || {});
const fromMin = m => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;

// ---------------- Data loading ----------------
async function loadLive() {
  setSync('Syncing…');
  const [calendars, store] = await Promise.all([G.listCalendars(), loadStore()]);
  state.calendars = calendars;
  state.store = store;
  state.cc = await G.ensureCcCalendars(calendars);
  const kinds = { ...lsGet('cc_cal_kinds', {}), ...(store.settings.calKinds || {}) };
  for (const c of calendars) if (!kinds[c.id]) kinds[c.id] = G.guessKind(c);
  kinds[state.cc.catchup] = 'catchup'; kinds[state.cc.gym] = 'gym'; kinds[state.cc.admin] = 'admin';
  state.calKinds = kinds;

  const from = addDays(startOfWeek(Date.now()), -7), to = addDays(startOfWeek(Date.now()), 28);
  const lists = await Promise.all(calendars.filter(c => kinds[c.id] !== 'hide').map(async c => {
    const items = await G.listEvents(c.id, from, to).catch(() => []);
    return items.filter(g => g.status !== 'cancelled').map(g => {
      const e = G.normalise(g, c.id, kinds[c.id]);
      e.readOnly = c.access === 'reader' || c.access === 'freeBusyReader';
      if (e.kind === 'admin' && /deadline|due|closes/i.test(e.title) && e.allDay) e.kind = 'deadline';
      return e;
    });
  }));
  state.events = lists.flat();
  // Queue: from the store (synced from the laptop); fall back to items seen on CC Catch-up.
  if (!state.store.queue.length) {
    const seen = new Map();
    for (const e of state.events.filter(e => e.kind === 'catchup' && e.ccId)) seen.set(e.ccId, { id: e.ccId, title: '', release: '', done: e.done });
    state.store.queue = [...seen.values()];
  }
  setSync(`Synced ${fmtT(Date.now())}`);
}

function loadDemo() {
  const m = mockData();
  state.events = m.events;
  state.store = m.store;
  setSync('Demo data', true);
}

async function load() {
  if (state.demo) loadDemo();
  else {
    try { await loadLive(); }
    catch (e) { toast(e.message); if (!state.store) { state.demo = true; loadDemo(); } }
  }
  $('#demo-banner').hidden = !state.demo;
  $('#connect').hidden = !G.enabled();
  $('#connect-top').hidden = !G.enabled() || !state.demo;
  if (!G.enabled()) $('#demo-banner span').textContent = 'Showing example data. Add your Google client ID in config.js to connect your calendars.';
  $('#signout').hidden = state.demo;
  await reschedule();
  render();
  loadWeather();
}

// ---------------- Scheduling ----------------
function schedEvents() {
  return state.events.filter(e => !e.allDay).map(e => ({
    id: e.id,
    kind: e.kind === 'catchup' ? 'catchup' : e.kind === 'gym' ? 'gym' : 'fixed',
    start: e.start, end: e.end, ccId: e.ccId, pinned: e.pinned, done: e.done,
  }));
}

async function reschedule() {
  const items = state.store.queue;
  const actions = plan({ events: schedEvents(), items, now: Date.now(), config: schedConfig() });
  if (!actions.length) return;
  for (const a of actions) {
    try {
      if (a.op === 'move') {
        const e = state.events.find(x => x.id === a.eventId);
        if (!state.demo) await G.patchEvent(e.calId, e.id, { start: a.start, end: a.end, priv: { cc_type: a.kind, ...(e.ccId ? { cc_id: e.ccId } : {}), status: 'todo', moved: '1' } });
        Object.assign(e, { start: a.start, end: a.end, moved: true });
      } else {
        const item = items.find(i => i.id === a.ccId);
        const title = a.kind === 'gym' ? 'Gym' : `Catch-up · ${a.ccId}`;
        const calId = a.kind === 'gym' ? state.cc.gym : state.cc.catchup;
        let id = `local-${Math.random().toString(36).slice(2)}`;
        if (!state.demo) {
          const g = await G.insertEvent(calId, { title, start: a.start, end: a.end,
            location: item?.title || '', priv: { cc_type: a.kind, ...(a.ccId ? { cc_id: a.ccId } : {}), status: 'todo' } });
          id = g.id;
        }
        state.events.push({ id, calId, kind: a.kind, title, start: a.start, end: a.end, ccId: a.ccId, location: item?.title || '' });
      }
      if (a.op === 'move' || a.kind === 'catchup') state.moves.push(a);
    } catch (e) { toast(e.message); break; }
  }
}

// ---------------- Rendering ----------------
function setSync(text, demo = false) {
  $('#sync-text').textContent = text;
  $('#sync').classList.toggle('demo', demo);
}

function render() {
  const now = Date.now();
  const h = new Date().getHours();
  $('#greeting').textContent = h < 12 ? 'Morning, Gabriel' : h < 18 ? 'Afternoon, Gabriel' : 'Evening, Gabriel';
  $('#today-date').textContent = fmtD(now, { weekday: 'long', day: 'numeric', month: 'long' });
  renderToday(now); renderWeek(now); renderQueue(now); renderMore(now); renderMoves();
}

function evMeta(e) {
  const bits = [];
  if (e.location) bits.push(esc(e.location));
  if (e.kind !== 'uni' && e.kind !== 'google' && !e.title.includes(KIND_LABEL[e.kind])) bits.unshift(KIND_LABEL[e.kind]);
  return bits.join(' · ');
}
function tags(e) {
  return (e.moved ? '<span class="tag moved">moved</span>' : '') + (e.pinned ? '<span class="tag pin">pinned</span>' : '') + (e.done ? '<span class="tag">done</span>' : '');
}

function renderToday(now) {
  const today = state.events.filter(e => sameDay(e.start, now) && !e.allDay).sort((a, b) => a.start - b.start);
  const allDay = state.events.filter(e => e.allDay && now >= e.start && now < e.end);
  $('#today-count').textContent = `${today.length} ${today.length === 1 ? 'thing' : 'things'}`;
  let html = allDay.map(e => `<button class="tl-item k-${e.kind}" data-ev="${e.id}"><span class="t">all day</span><span class="body"><span class="title">${esc(e.title)}</span></span></button>`).join('');
  let nowDrawn = false;
  for (const e of today) {
    if (!nowDrawn && e.start > now) { html += '<div class="now-line" aria-label="Now"></div>'; nowDrawn = true; }
    const cls = e.end < now ? 'past' : e.start <= now ? 'now' : '';
    html += `<button class="tl-item k-${e.kind} ${cls}" data-ev="${e.id}">
      <span class="t mono">${fmtT(e.start)}</span>
      <span class="body"><span class="title">${esc(e.title)}${tags(e)}</span><span class="sub">${fmtT(e.start)}–${fmtT(e.end)}${evMeta(e) ? ' · ' + evMeta(e) : ''}</span></span></button>`;
  }
  if (!nowDrawn && today.length) html += '<div class="now-line"></div>';
  $('#timeline').innerHTML = html || '<div class="empty">Nothing scheduled today.</div>';

  const next = nextCatchup(now);
  $('#next-catchup').innerHTML = next
    ? `<div class="tl-item k-catchup" data-ev="${next.ev?.id || ''}"><span class="t mono">${next.ev ? fmtT(next.ev.start) : '—'}</span><span class="body"><span class="title mono">${esc(next.item.id)}</span><span class="sub">${esc(next.item.title)}${next.ev ? ' · ' + fmtD(next.ev.start) : ' · not scheduled yet'}</span></span></div>`
    : '<div class="empty">All caught up.</div>';
}

function nextCatchup(now) {
  const open = state.store.queue.filter(i => !i.done);
  if (!open.length) return null;
  const withEv = open.map(item => ({ item, ev: state.events.filter(e => e.kind === 'catchup' && e.ccId === item.id && e.end > now).sort((a, b) => a.start - b.start)[0] }));
  withEv.sort((a, b) => (a.ev?.start ?? Infinity) - (b.ev?.start ?? Infinity));
  return withEv[0];
}

function renderWeek(now) {
  const mon = addDays(startOfWeek(now), 7 * state.weekOffset);
  const days = [...Array(7)].map((_, i) => addDays(mon, i));
  $('#week-title').textContent = state.weekOffset === 0 ? 'This week' : state.weekOffset === 1 ? 'Next week' : `Week of ${fmtD(mon, { day: 'numeric', month: 'short' })}`;
  const H0 = 8, H1 = 22, HOUR = 44;
  const inDay = d => state.events.filter(e => !e.allDay && sameDay(e.start, d));
  const allDayOn = d => state.events.filter(e => e.allDay && d >= e.start && d < e.end);

  let head = '<div></div>', cols = '<div class="wg-hours">';
  for (let h = H0 + 1; h < H1; h++) cols += `<span style="top:${(h - H0) * HOUR}px">${String(h).padStart(2, '0')}</span>`;
  cols += '</div>';
  let ad = '<div>all day</div>';
  for (const d of days) {
    const isToday = sameDay(d, now), wd = new Date(d).getDay();
    head += `<div class="wg-head ${isToday ? 'today' : ''}">${fmtD(d, { weekday: 'short' })}<b>${new Date(d).getDate()}</b></div>`;
    ad += `<div>${allDayOn(d).map(e => `<button class="chip-ev k-${e.kind}" data-ev="${e.id}" title="${esc(e.title)}">${esc(e.title)}</button>`).join('')}</div>`;
    let col = `<div class="wg-col ${wd === 0 || wd === 6 ? 'weekend' : ''}">`;
    // Overlapping events share the column side by side.
    const evs = inDay(d).sort((a, b) => a.start - b.start || b.end - a.end);
    const lanes = [], laneOf = new Map(), groups = [];
    let group = [], groupEnd = -Infinity;
    for (const e of evs) {
      if (e.start >= groupEnd && group.length) { groups.push(group); group = []; lanes.length = 0; }
      let l = lanes.findIndex(end => end <= e.start);
      if (l < 0) l = lanes.length;
      lanes[l] = e.end; laneOf.set(e, l); group.push(e); groupEnd = Math.max(groupEnd, e.end);
    }
    if (group.length) groups.push(group);
    for (const g of groups) {
      const n = Math.max(...g.map(e => laneOf.get(e))) + 1;
      for (const e of g) {
        const s = new Date(e.start), top = ((s.getHours() + s.getMinutes() / 60) - H0) * HOUR;
        const hgt = Math.max(18, (e.end - e.start) / 3_600_000 * HOUR - 2);
        if (top + hgt < 0 || top > (H1 - H0) * HOUR) continue;
        const w = 100 / n, l = laneOf.get(e) * w;
        col += `<button class="wg-ev k-${e.kind} ${e.done ? 'done' : ''}" data-ev="${e.id}" title="${esc(e.title)} ${fmtT(e.start)}–${fmtT(e.end)}" style="top:${Math.max(0, top)}px;height:${hgt}px;left:calc(${l}% + 3px);width:calc(${w}% - 6px);right:auto"><span class="tt">${fmtT(e.start)}</span> ${esc(e.title)}</button>`;
      }
    }
    if (isToday) { const n = new Date(); const top = ((n.getHours() + n.getMinutes() / 60) - H0) * HOUR; if (top > 0 && top < (H1 - H0) * HOUR) col += `<div class="wg-now" style="top:${top}px"></div>`; }
    cols += col + '</div>';
  }
  $('#week-grid-wrap').innerHTML = `<div class="week-grid" style="--hour:${HOUR}px;--h0:${H0};--h1:${H1}">${head}</div><div class="wg-allday">${ad}</div><div class="week-grid" style="--hour:${HOUR}px;--h0:${H0};--h1:${H1}">${cols}</div>`;

  // Phone agenda
  $('#agenda').innerHTML = days.map(d => {
    const evs = [...allDayOn(d), ...inDay(d).sort((a, b) => a.start - b.start)];
    const isToday = sameDay(d, now);
    return `<div><h3 class="${isToday ? 'today' : ''}">${fmtD(d, { weekday: 'long', day: 'numeric', month: 'short' })}${isToday ? ' · today' : ''}</h3>${
      evs.length ? evs.map(e => `<button class="tl-item k-${e.kind} ${e.end < now ? 'past' : ''}" data-ev="${e.id}"><span class="t mono">${e.allDay ? 'all day' : fmtT(e.start)}</span><span class="body"><span class="title">${esc(e.title)}${tags(e)}</span><span class="sub">${e.allDay ? '' : fmtT(e.start) + '–' + fmtT(e.end)}${evMeta(e) ? ' · ' + evMeta(e) : ''}</span></span></button>`).join('')
      : '<div class="empty">Free</div>'}</div>`;
  }).join('');
}

function renderQueue(now) {
  const q = [...state.store.queue].sort((a, b) => Number(a.done) - Number(b.done) || (a.release || '').localeCompare(b.release || ''));
  const done = q.filter(i => i.done).length, open = q.length - done;
  const pct = q.length ? Math.round(done / q.length * 100) : 100;
  const ring = $('#ring'); ring.style.setProperty('--p', pct); ring.dataset.label = `${pct}%`;
  $('#queue-count').textContent = `${open} to go`;
  $('#queue-summary').innerHTML = `<b>${open}</b> lecture${open === 1 ? '' : 's'} outstanding`;
  const last = state.events.filter(e => e.kind === 'catchup' && !e.done && e.end > now).sort((a, b) => b.end - a.end)[0];
  $('#queue-eta').textContent = open ? (last ? `Clear by ${fmtD(last.end)} at the current plan` : 'Not scheduled yet') : 'Fully caught up';
  $('#queue').innerHTML = q.map(i => {
    const ev = state.events.filter(e => e.kind === 'catchup' && e.ccId === i.id && (i.done || e.end > now)).sort((a, b) => a.start - b.start)[0];
    const when = i.done ? 'done' : ev ? `${fmtD(ev.start, { weekday: 'short', day: 'numeric' })} ${fmtT(ev.start)}` : 'not scheduled';
    return `<li class="${i.done ? 'done' : ''}">
      <input type="checkbox" id="q-${esc(i.id).replace(/\s/g, '_')}" data-q="${esc(i.id)}" ${i.done ? 'checked' : ''} aria-label="Mark ${esc(i.id)} done">
      <label for="q-${esc(i.id).replace(/\s/g, '_')}"><span class="code">${esc(i.id)}</span><br><span class="rel">${esc(i.title || '')}${i.release ? ' · released ' + fmtD(new Date(i.release).getTime(), { day: 'numeric', month: 'short' }) : ''}</span></label>
      <span class="when ${!i.done && !ev ? 'unsched' : ''}">${when}</span></li>`;
  }).join('') || '<li class="empty">Queue is empty. Run the laptop sync to load catch-up-queue.md.</li>';
}

function renderMore(now) {
  const dls = state.events.filter(e => e.kind === 'deadline' && e.end > now).sort((a, b) => a.start - b.start).slice(0, 8);
  $('#deadlines').innerHTML = dls.map(e => {
    const days = Math.ceil((startOfDay(e.start) - startOfDay(now)) / 86_400_000);
    const cls = days <= 3 ? 'soon' : days <= 10 ? 'near' : '';
    return `<li><button class="tl-item k-deadline" data-ev="${e.id}" style="padding:4px 0"><span class="t mono">${fmtD(e.start, { day: 'numeric', month: 'short' })}</span><span class="body"><span class="title">${esc(e.title)}</span></span></button><span class="count ${cls}">${days <= 0 ? 'today' : days + 'd'}</span></li>`;
  }).join('') || '<li class="empty">No deadlines found. Subscribe your Blackboard calendar in Google (see README).</li>';

  const mon = startOfWeek(now), sun = addDays(mon, 7);
  const gym = state.events.filter(e => e.kind === 'gym' && e.start >= mon && e.start < sun).sort((a, b) => a.start - b.start);
  const target = schedConfig().gym.perWeek;
  const doneN = gym.filter(e => e.end < now).length;
  $('#gym-count').textContent = `${doneN} of ${target} done`;
  $('#gym-dots').innerHTML = [...Array(Math.max(target, gym.length))].map((_, i) => {
    const e = gym[i];
    if (!e) return '<span title="Not placed">–</span>';
    return `<span class="${e.end < now ? 'done' : 'planned'}" title="${fmtD(e.start)} ${fmtT(e.start)}">${fmtD(e.start, { weekday: 'narrow' })}</span>`;
  }).join('');

  const jobs = state.store.jobs || [];
  $('#jobs').innerHTML = jobs.map((j, i) => `<li><span class="co">${esc(j.co)}${j.example ? '<span class="tag">example</span>' : ''}</span><span class="status ${esc(j.status)}">${esc(j.status)}</span><span class="role">${esc(j.role)}</span><span class="next">${esc(j.next || '')}</span></li>`).join('')
    || '<li class="empty">No applications logged yet.</li>';

  const adminEv = state.events.filter(e => e.kind === 'admin' && e.end > now).map(e => ({ title: e.title, due: e.start, ev: e.id }));
  const items = [...adminEv, ...(state.store.admin || [])].sort((a, b) => (a.due ?? Infinity) - (b.due ?? Infinity));
  $('#admin').innerHTML = items.map(a => {
    const days = a.due ? Math.ceil((startOfDay(a.due) - startOfDay(now)) / 86_400_000) : null;
    const cls = days != null && days <= 7 ? 'soon' : days != null && days <= 30 ? 'near' : '';
    return `<li><span>${esc(a.title)}${a.example ? '<span class="tag">example</span>' : ''}</span><span class="count ${cls}">${days == null ? 'to do' : fmtD(a.due, { day: 'numeric', month: 'short' })}</span></li>`;
  }).join('') || '<li class="empty">Nothing due.</li>';
}

function renderMoves() {
  $('#moves-panel').hidden = !state.moves.length;
  $('#moves').innerHTML = state.moves.map(a => `<li><span class="mono">${esc(a.ccId || 'Gym')}</span> → ${fmtD(a.start)} ${fmtT(a.start)} <span class="muted">· ${esc(a.reason)}</span></li>`).join('');
}

// ---------------- Weather ----------------
async function loadWeather() {
  const now = Date.now();
  try {
    state.forecast = state.forecast || await getForecast();
    let day = now;
    let uni = state.events.filter(e => e.kind === 'uni' && sameDay(e.start, day) && e.end > now);
    if (!uni.length) { day = addDays(startOfDay(now), 1); uni = state.events.filter(e => e.kind === 'uni' && sameDay(e.start, day)); }
    if (!uni.length) { $('#ride').innerHTML = '<span class="empty">No uni today or tomorrow, so no commute to check.</span>'; $('#ride-when').textContent = ''; return; }
    uni.sort((a, b) => a.start - b.start);
    const v = rideVerdict(state.forecast, uni[0].start, Math.max(...uni.map(e => e.end)));
    if (!v) throw new Error('Forecast does not cover the trip yet.');
    $('#ride-when').textContent = sameDay(day, now) ? 'today' : 'tomorrow';
    $('#ride').innerHTML = `<div class="verdict ${v.level}">${v.label}</div>
      <div class="why">${v.reasons.length ? esc(v.reasons.join(', ')) : 'Dry, light wind'} · leave ${fmtT(v.leaveAt)}</div>
      <div class="nums mono">gust ${Math.round(v.gust)} km/h · rain ${v.rain.toFixed(1)} mm/h · ${Math.round(v.temp)} °C</div>`;
  } catch (e) {
    $('#ride').innerHTML = `<span class="empty">${esc(e.message)}</span>`;
  }
}

// ---------------- Sheets ----------------
function openSheet(html, onMount) {
  const root = $('#sheet-root');
  root.innerHTML = `<div class="sheet-bg"><div class="sheet" role="dialog" aria-modal="true">${html}</div></div>`;
  const bg = root.firstElementChild;
  bg.addEventListener('click', e => { if (e.target === bg) closeSheet(); });
  document.addEventListener('keydown', escClose);
  onMount?.(bg.firstElementChild);
  bg.querySelector('input, button')?.focus();
}
function escClose(e) { if (e.key === 'Escape') closeSheet(); }
function closeSheet() { $('#sheet-root').innerHTML = ''; document.removeEventListener('keydown', escClose); }

function toast(msg) {
  const t = $('#toast'); t.textContent = msg; t.hidden = false;
  clearTimeout(toast.t); toast.t = setTimeout(() => { t.hidden = true; }, 3500);
}

const pad = n => String(n).padStart(2, '0');
const dateVal = ms => { const d = new Date(ms); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const timeVal = ms => { const d = new Date(ms); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };

function openAdd(type = 'event') {
  const t = Date.now() + 3_600_000; const rounded = Math.ceil(t / 1_800_000) * 1_800_000;
  const openQ = state.store.queue.filter(i => !i.done);
  openSheet(`
    <h2>Add to calendar</h2>
    <div class="chips" id="add-type">
      ${['event:Event', 'deadline:Deadline', 'gym:Gym', 'admin:Admin', 'catchup:Catch-up'].map(s => { const [k, l] = s.split(':'); return `<button type="button" data-k="${k}" aria-pressed="${k === type}">${l}</button>`; }).join('')}
    </div>
    <form id="add-form" class="sheet-form" style="display:grid;gap:12px">
      <div class="field" id="f-title-wrap"><label for="f-title">Title</label><input id="f-title" required placeholder="e.g. Supervisor meeting"></div>
      <div class="field" id="f-q-wrap" hidden><label for="f-q">Lecture</label><select id="f-q">${openQ.map(i => `<option value="${esc(i.id)}">${esc(i.id)} · ${esc(i.title)}</option>`).join('')}</select></div>
      <div class="row">
        <div class="field"><label for="f-date">Date</label><input type="date" id="f-date" value="${dateVal(rounded)}" required></div>
        <div class="field" id="f-start-wrap"><label for="f-start">Start</label><input type="time" id="f-start" value="${timeVal(rounded)}" step="900"></div>
        <div class="field" id="f-end-wrap"><label for="f-end">End</label><input type="time" id="f-end" value="${timeVal(rounded + 3_600_000)}" step="900"></div>
      </div>
      <div class="field" id="f-loc-wrap"><label for="f-loc">Where (optional)</label><input id="f-loc"></div>
      <p class="muted" id="f-hint" style="margin:0;font-size:12px"></p>
      <div class="actions"><button type="button" class="btn" id="f-cancel">Cancel</button><button class="btn primary" id="f-save">Add</button></div>
    </form>`, sheet => {
    let kind = type;
    const sync = () => {
      sheet.querySelectorAll('#add-type button').forEach(b => b.setAttribute('aria-pressed', b.dataset.k === kind));
      const allDay = kind === 'deadline' || kind === 'admin';
      sheet.querySelector('#f-start-wrap').hidden = allDay; sheet.querySelector('#f-end-wrap').hidden = allDay;
      sheet.querySelector('#f-q-wrap').hidden = kind !== 'catchup';
      sheet.querySelector('#f-title-wrap').hidden = kind === 'catchup' || kind === 'gym';
      sheet.querySelector('#f-title').required = !(kind === 'catchup' || kind === 'gym');
      sheet.querySelector('#f-loc-wrap').hidden = allDay || kind === 'catchup';
      sheet.querySelector('#f-hint').textContent = {
        event: 'Goes in your main Google Calendar. Catch-up and gym blocks move out of its way.',
        deadline: 'All-day item in CC Admin, shown with a countdown.',
        admin: 'All-day reminder in CC Admin (MOT, insurance, renewals).',
        gym: 'Pinned gym session. It counts towards the weekly target and won’t be moved.',
        catchup: 'Pinned catch-up block. The planner won’t move it.',
      }[kind];
      if (kind === 'gym') { sheet.querySelector('#f-start').value = '17:30'; sheet.querySelector('#f-end').value = '19:00'; }
    };
    sheet.querySelector('#add-type').addEventListener('click', e => { const b = e.target.closest('button'); if (b) { kind = b.dataset.k; sync(); } });
    sheet.querySelector('#f-cancel').addEventListener('click', closeSheet);
    sheet.querySelector('#add-form').addEventListener('submit', async e => {
      e.preventDefault();
      const date = sheet.querySelector('#f-date').value;
      const allDay = kind === 'deadline' || kind === 'admin';
      const start = new Date(`${date}T${allDay ? '00:00' : sheet.querySelector('#f-start').value}`).getTime();
      let end = allDay ? addDays(start, 1) : new Date(`${date}T${sheet.querySelector('#f-end').value}`).getTime();
      if (end <= start) return toast('End time must be after the start.');
      const ccId = kind === 'catchup' ? sheet.querySelector('#f-q').value : undefined;
      const title = kind === 'gym' ? 'Gym' : kind === 'catchup' ? `Catch-up · ${ccId}` : sheet.querySelector('#f-title').value.trim();
      const location = sheet.querySelector('#f-loc').value.trim();
      const calKind = kind === 'event' ? 'google' : kind;
      const calId = { event: state.calendars.find(c => c.primary)?.id, deadline: state.cc.admin, admin: state.cc.admin, gym: state.cc.gym, catchup: state.cc.catchup }[kind];
      const priv = kind === 'event' ? null : { cc_type: kind, ...(ccId ? { cc_id: ccId } : {}), status: 'todo', ...(kind === 'gym' || kind === 'catchup' ? { pinned: '1' } : {}) };
      sheet.querySelector('#f-save').disabled = true;
      try {
        let id = `local-${Math.random().toString(36).slice(2)}`;
        if (!state.demo) id = (await G.insertEvent(calId, { title, start, end, allDay, location, priv })).id;
        if (ccId) { // a pinned block replaces any planned block for the same lecture
          for (const old of state.events.filter(x => x.kind === 'catchup' && x.ccId === ccId && x.end > Date.now() && !x.pinned)) {
            if (!state.demo) await G.deleteEvent(old.calId, old.id).catch(() => {});
            state.events = state.events.filter(x => x !== old);
          }
        }
        state.events.push({ id, calId, kind: calKind, title, start, end, allDay, location, ccId, pinned: !!priv?.pinned });
        closeSheet();
        await reschedule();
        render();
        toast(`Added ${title}`);
      } catch (err) { toast(err.message); sheet.querySelector('#f-save').disabled = false; }
    });
    sync();
  });
}

function openEvent(id) {
  const e = state.events.find(x => x.id === id);
  if (!e) return;
  const own = ['catchup', 'gym', 'admin', 'deadline'].includes(e.kind) && [state.cc.catchup, state.cc.gym, state.cc.admin].includes(e.calId) || state.demo && ['catchup', 'gym'].includes(e.kind);
  const item = e.ccId && state.store.queue.find(i => i.id === e.ccId);
  openSheet(`
    <div><span class="label">${KIND_LABEL[e.kind]}</span><h2>${esc(e.title)}</h2></div>
    <div class="muted">${e.allDay ? fmtD(e.start, { weekday: 'long', day: 'numeric', month: 'long' }) : `${fmtD(e.start, { weekday: 'long', day: 'numeric', month: 'long' })}, ${fmtT(e.start)}–${fmtT(e.end)}`}${e.location ? ' · ' + esc(e.location) : ''}</div>
    ${item ? `<div>${esc(item.title)}</div>` : ''}
    ${e.moved ? '<div class="muted" style="font-size:13px">Moved by the planner.</div>' : ''}
    <div class="actions">
      ${e.link ? `<a class="btn" href="${esc(e.link)}" target="_blank" rel="noopener">Open in Google</a>` : ''}
      ${own && !e.allDay ? `<button class="btn" id="ev-pin">${e.pinned ? 'Unpin' : 'Pin here'}</button>` : ''}
      ${own && e.kind === 'catchup' && !e.done ? '<button class="btn primary" id="ev-done">Mark done</button>' : ''}
      ${own ? '<button class="btn danger" id="ev-del">Remove</button>' : ''}
      <button class="btn" id="ev-close">Close</button>
    </div>`, sheet => {
    sheet.querySelector('#ev-close').addEventListener('click', closeSheet);
    sheet.querySelector('#ev-pin')?.addEventListener('click', async () => {
      e.pinned = !e.pinned;
      if (!state.demo) await G.patchEvent(e.calId, e.id, { priv: { cc_type: e.kind, ...(e.ccId ? { cc_id: e.ccId } : {}), status: e.done ? 'done' : 'todo', pinned: e.pinned ? '1' : '0' } }).catch(x => toast(x.message));
      closeSheet(); render(); toast(e.pinned ? 'Pinned. The planner won’t move it.' : 'Unpinned');
    });
    sheet.querySelector('#ev-done')?.addEventListener('click', async () => { closeSheet(); await markDone(e.ccId, true); });
    sheet.querySelector('#ev-del')?.addEventListener('click', async () => {
      const btn = sheet.querySelector('#ev-del');
      if (btn.dataset.confirm !== '1') { btn.dataset.confirm = '1'; btn.textContent = 'Tap again to remove'; return; }
      if (!state.demo) await G.deleteEvent(e.calId, e.id).catch(x => toast(x.message));
      state.events = state.events.filter(x => x !== e);
      closeSheet(); await reschedule(); render(); toast('Removed');
    });
  });
}

async function markDone(ccId, done) {
  const item = state.store.queue.find(i => i.id === ccId);
  if (!item) return;
  item.done = done;
  item.doneAt = done ? new Date().toISOString().slice(0, 10) : undefined;
  const evs = state.events.filter(e => e.kind === 'catchup' && e.ccId === ccId);
  for (const e of evs) {
    e.done = done;
    if (!state.demo) await G.patchEvent(e.calId, e.id, { title: (done ? '✓ ' : '') + `Catch-up · ${ccId}`, priv: { cc_type: 'catchup', cc_id: ccId, status: done ? 'done' : 'todo' } }).catch(x => toast(x.message));
  }
  if (!state.demo) await saveStore(state.store).catch(x => toast(x.message));
  if (done) { // free the remaining future blocks of this lecture
    for (const e of evs.filter(e => e.start > Date.now())) {
      if (!state.demo) await G.deleteEvent(e.calId, e.id).catch(() => {});
      state.events = state.events.filter(x => x !== e);
    }
  }
  await reschedule();
  render();
  toast(done ? `${ccId} done` : `${ccId} back in the queue`);
}

function openSettings() {
  const s = state.store.settings || {};
  const cfg = schedConfig();
  const cals = state.demo ? [] : state.calendars;
  openSheet(`
    <h2>Calendars &amp; rules</h2>
    ${cals.length ? `<div class="field"><span class="label">What each calendar is</span>${cals.map(c => `
      <div class="row" style="align-items:center"><span style="overflow-wrap:anywhere">${esc(c.name)}</span>
      <select data-cal="${esc(c.id)}" ${Object.values(state.cc).includes(c.id) ? 'disabled' : ''}>
        ${[['uni', 'Uni timetable'], ['deadline', 'Deadlines (Blackboard)'], ['google', 'Personal'], ['hide', 'Hide']].map(([k, l]) => `<option value="${k}" ${state.calKinds[c.id] === k ? 'selected' : ''}>${l}</option>`).join('')}
        ${Object.values(state.cc).includes(c.id) ? '<option selected>Command Centre</option>' : ''}
      </select></div>`).join('')}</div>` : '<p class="muted" style="margin:0">Connect Google to choose which calendar is your timetable and which is Blackboard.</p>'}
    <div class="row">
      <div class="field"><label for="s-gym">Gym sessions / week</label><input type="number" id="s-gym" min="0" max="7" value="${cfg.gym.perWeek}"></div>
      <div class="field"><label for="s-gymfrom">Gym earliest</label><input type="time" id="s-gymfrom" value="${fromMin(cfg.gym.from)}" step="900"></div>
      <div class="field"><label for="s-gymto">Gym finish by</label><input type="time" id="s-gymto" value="${fromMin(cfg.gym.to)}" step="900"></div>
    </div>
    <div class="row">
      <div class="field"><label for="s-sfrom">Catch-up from</label><input type="time" id="s-sfrom" value="${fromMin(cfg.catchup.tiers[0].from)}" step="900"></div>
      <div class="field"><label for="s-sto">Catch-up until</label><input type="time" id="s-sto" value="${fromMin(cfg.catchup.tiers[0].to)}" step="900"></div>
      <div class="field"><label for="s-wkend">Weekends</label><select id="s-wkend"><option value="1" ${s.weekend !== false ? 'selected' : ''}>Only if behind</option><option value="0" ${s.weekend === false ? 'selected' : ''}>Never</option></select></div>
    </div>
    <div class="actions"><button class="btn" id="s-cancel">Cancel</button><button class="btn primary" id="s-save">Save</button></div>`, sheet => {
    sheet.querySelector('#s-cancel').addEventListener('click', closeSheet);
    sheet.querySelector('#s-save').addEventListener('click', async () => {
      const ns = state.store.settings = { ...s,
        gymPerWeek: +sheet.querySelector('#s-gym').value,
        gymFrom: sheet.querySelector('#s-gymfrom').value, gymTo: sheet.querySelector('#s-gymto').value,
        studyFrom: sheet.querySelector('#s-sfrom').value, studyTo: sheet.querySelector('#s-sto').value,
        weekend: sheet.querySelector('#s-wkend').value === '1',
      };
      const kinds = {};
      sheet.querySelectorAll('select[data-cal]:not([disabled])').forEach(sel => { kinds[sel.dataset.cal] = sel.value; });
      if (Object.keys(kinds).length) { ns.calKinds = kinds; lsSet('cc_cal_kinds', kinds); }
      closeSheet();
      if (!state.demo) await saveStore(state.store).catch(x => toast(x.message));
      await load();
      toast('Saved');
    });
  });
}

function openListAdd(kind) {
  const isJob = kind === 'job';
  openSheet(`<h2>${isJob ? 'Add application' : 'Add admin item'}</h2>
    <form id="la" style="display:grid;gap:12px">
      ${isJob ? `<div class="row"><div class="field"><label for="la-co">Company</label><input id="la-co" required></div><div class="field"><label for="la-role">Role</label><input id="la-role" required></div></div>
      <div class="row"><div class="field"><label for="la-status">Status</label><select id="la-status"><option value="todo">To apply</option><option value="applied">Applied</option><option value="interview">Interview</option><option value="closed">Closed</option></select></div>
      <div class="field"><label for="la-next">Next step</label><input id="la-next" placeholder="e.g. Closes 12 Dec"></div></div>`
      : `<div class="field"><label for="la-title">What</label><input id="la-title" required placeholder="e.g. Book EN125 service"></div>
      <div class="field"><label for="la-due">Due (optional)</label><input type="date" id="la-due"></div>`}
      <div class="actions"><button type="button" class="btn" id="la-cancel">Cancel</button><button class="btn primary">Add</button></div>
    </form>`, sheet => {
    sheet.querySelector('#la-cancel').addEventListener('click', closeSheet);
    sheet.querySelector('#la').addEventListener('submit', async e => {
      e.preventDefault();
      const v = id => sheet.querySelector(id).value.trim();
      if (isJob) state.store.jobs = [{ co: v('#la-co'), role: v('#la-role'), status: v('#la-status'), next: v('#la-next') }, ...(state.store.jobs || []).filter(j => !j.example)];
      else state.store.admin = [...(state.store.admin || []).filter(a => !a.example), { title: v('#la-title'), due: v('#la-due') ? new Date(v('#la-due') + 'T00:00').getTime() : null }];
      closeSheet();
      if (!state.demo) await saveStore(state.store).catch(x => toast(x.message));
      render();
    });
  });
}

// ---------------- Wiring ----------------
function setTab(tab) {
  state.tab = tab;
  document.querySelectorAll('.view').forEach(v => v.classList.toggle('active', v.dataset.view === tab));
  document.querySelectorAll('.tabbar button').forEach(b => b.setAttribute('aria-selected', b.dataset.tab === tab));
  if (location.hash.slice(1) !== tab) history.replaceState(null, '', tab === 'today' ? location.pathname : `#${tab}`);
  window.scrollTo({ top: 0 });
}
const TABS = ['today', 'week', 'catchup', 'more'];
if (TABS.includes(location.hash.slice(1))) setTab(location.hash.slice(1));

document.addEventListener('click', e => {
  const ev = e.target.closest('[data-ev]');
  if (ev && ev.dataset.ev) return openEvent(ev.dataset.ev);
  const tab = e.target.closest('[data-tab]');
  if (tab) return setTab(tab.dataset.tab);
  const go = e.target.closest('[data-goto]');
  if (go) return setTab(go.dataset.goto);
});
document.addEventListener('change', e => {
  if (e.target.matches('[data-q]')) markDone(e.target.dataset.q, e.target.checked);
});
$('#fab').addEventListener('click', () => openAdd());
$('#refresh').addEventListener('click', () => { state.forecast = null; load(); });
$('#wk-prev').addEventListener('click', () => { state.weekOffset--; renderWeek(Date.now()); });
$('#wk-next').addEventListener('click', () => { state.weekOffset++; renderWeek(Date.now()); });
$('#wk-today').addEventListener('click', () => { state.weekOffset = 0; renderWeek(Date.now()); });
$('#open-settings').addEventListener('click', openSettings);
$('#add-job').addEventListener('click', () => openListAdd('job'));
$('#add-admin').addEventListener('click', () => openListAdd('admin'));
$('#theme-toggle').addEventListener('click', () => {
  const cur = document.documentElement.dataset.theme || (matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark');
  const next = cur === 'dark' ? 'light' : 'dark';
  document.documentElement.dataset.theme = next; lsSet('cc_theme', next);
});
const connect = async () => {
  try { await G.signIn(true); state.demo = false; await load(); } catch (e) { toast(e.message); }
};
$('#connect').addEventListener('click', connect);
$('#connect-top').addEventListener('click', connect);
$('#signout').addEventListener('click', () => { G.signOut(); state.demo = true; state.moves = []; load(); });

const savedTheme = lsGet('cc_theme', null);
if (savedTheme) document.documentElement.dataset.theme = savedTheme;
setInterval(() => render(), 60_000);
document.addEventListener('visibilitychange', () => { if (!document.hidden && !state.demo) load(); });
if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js');
load();
