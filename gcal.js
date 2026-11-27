// Google sign-in + Calendar API wrapper (browser).
import { GOOGLE_CLIENT_ID, SCOPES, CC_CALENDARS } from './config.js';

const API = 'https://www.googleapis.com/calendar/v3';
let tokenClient = null;
let token = null;

function saved() {
  try { const t = JSON.parse(localStorage.getItem('cc_token') || 'null'); return t && t.exp > Date.now() + 60_000 ? t : null; }
  catch { return null; }
}

export const enabled = () => !!GOOGLE_CLIENT_ID;
export const hasSession = () => !!(token || saved()) || (() => { try { return localStorage.getItem('cc_signed_in') === '1'; } catch { return false; } })();

function waitForGis() {
  return new Promise((resolve, reject) => {
    const t0 = Date.now();
    (function poll() {
      if (window.google?.accounts?.oauth2) return resolve();
      if (Date.now() - t0 > 10_000) return reject(new Error('Google sign-in did not load. Check your connection.'));
      setTimeout(poll, 100);
    })();
  });
}

/** Get an access token. interactive=false tries a silent refresh (works if you've consented before). */
export async function signIn(interactive = true) {
  token = token || saved();
  if (token) return token.value;
  await waitForGis();
  return new Promise((resolve, reject) => {
    tokenClient = window.google.accounts.oauth2.initTokenClient({
      client_id: GOOGLE_CLIENT_ID,
      scope: SCOPES,
      prompt: interactive ? '' : 'none',
      callback: r => {
        if (r.error) return reject(new Error(r.error_description || r.error));
        token = { value: r.access_token, exp: Date.now() + (r.expires_in - 60) * 1000 };
        try { localStorage.setItem('cc_token', JSON.stringify(token)); localStorage.setItem('cc_signed_in', '1'); } catch {}
        resolve(token.value);
      },
      error_callback: e => reject(new Error(e.message || 'Sign-in was closed')),
    });
    tokenClient.requestAccessToken();
  });
}

export function signOut() {
  if (token && window.google?.accounts?.oauth2) window.google.accounts.oauth2.revoke(token.value, () => {});
  token = null;
  try { localStorage.removeItem('cc_token'); localStorage.removeItem('cc_signed_in'); } catch {}
}

export async function authFetch(url, opts = {}) {
  const t = await signIn(false).catch(() => signIn(true));
  const r = await fetch(url, { ...opts, headers: { Authorization: `Bearer ${t}`, ...(opts.body && typeof opts.body === 'string' ? { 'Content-Type': 'application/json' } : {}), ...(opts.headers || {}) } });
  if (r.status === 401) { token = null; try { localStorage.removeItem('cc_token'); } catch {} throw new Error('Google session expired. Tap Refresh to sign in again.'); }
  if (!r.ok) throw new Error(`Google Calendar error ${r.status}: ${(await r.text()).slice(0, 200)}`);
  return r.status === 204 ? null : r.json();
}

const api = (path, opts) => authFetch(API + path, opts);

export async function listCalendars() {
  const j = await api('/users/me/calendarList?maxResults=250');
  return j.items.map(c => ({ id: c.id, name: c.summaryOverride || c.summary, primary: !!c.primary, color: c.backgroundColor, access: c.accessRole }));
}

/** Make sure CC Catch-up / CC Gym / CC Admin exist. Returns {catchup: id, gym: id, admin: id}. */
export async function ensureCcCalendars(calendars) {
  const out = {};
  for (const [key, name] of Object.entries(CC_CALENDARS)) {
    let c = calendars.find(x => x.name === name);
    if (!c) {
      const j = await api('/calendars', { method: 'POST', body: JSON.stringify({ summary: name, timeZone: 'Europe/London' }) });
      c = { id: j.id, name };
      calendars.push(c);
    }
    out[key] = c.id;
  }
  return out;
}

export async function listEvents(calId, timeMin, timeMax) {
  const items = [];
  let page = '';
  do {
    const q = new URLSearchParams({ timeMin: new Date(timeMin).toISOString(), timeMax: new Date(timeMax).toISOString(),
      singleEvents: 'true', orderBy: 'startTime', maxResults: '2500', ...(page ? { pageToken: page } : {}) });
    const j = await api(`/calendars/${encodeURIComponent(calId)}/events?${q}`);
    items.push(...j.items);
    page = j.nextPageToken;
  } while (page);
  return items;
}

/** First guess at what a calendar is, from its name. Changeable in Settings. */
export function guessKind(cal) {
  if (/blackboard|learn ultra|\blearn\b/i.test(cal.name)) return 'deadline';
  if (/durham|outlook|timetable|uni/i.test(cal.name)) return 'uni';
  // The Durham Outlook feed arrives as a subscribed calendar simply called "Calendar".
  if (cal.name === 'Calendar' && /@import\.calendar\.google\.com$/.test(cal.id || '')) return 'uni';
  return 'google';
}

/** Convert a Google event to the app's shape. */
export function normalise(g, calId, kind) {
  const allDay = !!g.start.date;
  const p = g.extendedProperties?.private || {};
  const start = allDay ? new Date(g.start.date + 'T00:00:00').getTime() : new Date(g.start.dateTime).getTime();
  const end = allDay ? new Date(g.end.date + 'T00:00:00').getTime() : new Date(g.end.dateTime).getTime();
  return {
    id: g.id, calId, kind, title: g.summary || '(no title)', start, end, allDay,
    location: g.location || '', link: g.htmlLink,
    ccId: p.cc_id, pinned: p.pinned === '1', done: p.status === 'done', moved: p.moved === '1',
    readOnly: false,
  };
}

const toG = ms => ({ dateTime: new Date(ms).toISOString(), timeZone: 'Europe/London' });
const toDate = ms => { const d = new Date(ms); return { date: `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` }; };

export function insertEvent(calId, { title, start, end, allDay, location, priv }) {
  return api(`/calendars/${encodeURIComponent(calId)}/events`, { method: 'POST', body: JSON.stringify({
    summary: title, location,
    start: allDay ? toDate(start) : toG(start), end: allDay ? toDate(end) : toG(end),
    ...(priv ? { extendedProperties: { private: priv } } : {}),
  }) });
}

export function patchEvent(calId, id, { start, end, title, priv }) {
  const body = {};
  if (start != null) body.start = toG(start);
  if (end != null) body.end = toG(end);
  if (title) body.summary = title;
  if (priv) body.extendedProperties = { private: priv };
  return api(`/calendars/${encodeURIComponent(calId)}/events/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(body) });
}

export function deleteEvent(calId, id) {
  return api(`/calendars/${encodeURIComponent(calId)}/events/${encodeURIComponent(id)}`, { method: 'DELETE' });
}
