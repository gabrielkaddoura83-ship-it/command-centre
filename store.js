// Small app state (catch-up queue, applications, admin items, settings) kept as one JSON
// in the hidden Google Drive appDataFolder, so phone and laptop see the same thing.
import { authFetch } from './gcal.js';

const NAME = 'command-centre.json';
let fileId = null;

export const EMPTY = { queue: [], jobs: [], admin: [], settings: {}, updated: 0 };

export async function loadStore() {
  const q = new URLSearchParams({ spaces: 'appDataFolder', q: `name='${NAME}'`, fields: 'files(id)' });
  const list = await authFetch(`https://www.googleapis.com/drive/v3/files?${q}`);
  if (!list.files.length) return { ...EMPTY };
  fileId = list.files[0].id;
  const data = await authFetch(`https://www.googleapis.com/drive/v3/files/${fileId}?alt=media`);
  return { ...EMPTY, ...data };
}

export async function saveStore(data) {
  data.updated = Date.now();
  const body = JSON.stringify(data);
  if (fileId) {
    await authFetch(`https://www.googleapis.com/upload/drive/v3/files/${fileId}?uploadType=media`, { method: 'PATCH', body });
    return;
  }
  const boundary = 'cc' + Math.random().toString(36).slice(2);
  const meta = JSON.stringify({ name: NAME, parents: ['appDataFolder'], mimeType: 'application/json' });
  const multipart = `--${boundary}\r\nContent-Type: application/json\r\n\r\n${meta}\r\n--${boundary}\r\nContent-Type: application/json\r\n\r\n${body}\r\n--${boundary}--`;
  const j = await authFetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart',
    { method: 'POST', body: multipart, headers: { 'Content-Type': `multipart/related; boundary=${boundary}` } });
  fileId = j.id;
}
