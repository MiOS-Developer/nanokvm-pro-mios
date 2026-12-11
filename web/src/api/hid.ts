import { http } from '@/lib/http.ts';

// paste
export function paste(content: string) {
  return http.post('/api/hid/paste', { content });
}

// reset hid
export function reset() {
  return http.post('/api/hid/reset');
}

// get hid mode
export function getHidMode() {
  return http.get('/api/hid/mode');
}

// set hid mode
export function setHidMode(mode: string) {
  const data = {
    mode
  };
  return http.post('/api/hid/mode', data);
}

// get shortcuts
export function getShortcuts() {
  return http.get('/api/hid/shortcuts');
}

// add shortcut
export function addShortcut(keys: any[]) {
  const data = {
    keys
  };
  return http.post('/api/hid/shortcut', data);
}

// delete shortcut
export function deleteShortcut(id: string) {
  const data = {
    id
  };
  return http.delete('/api/hid/shortcut', data);
}

// get shortcut leader key
export function getLeaderKey() {
  return http.get('/api/hid/shortcut/leader-key');
}

// set shortcut leader key
export function setLeaderKey(key: string) {
  return http.post('/api/hid/shortcut/leader-key', { key });
}

// firmware key macro: optionally reset the host, then tap `key` every interval_ms for hold_s
// (servers without it answer 404)
export function startFirmwareMacro(data: {
  key: string;
  hold_s: number;
  interval_ms: number;
  reset: boolean;
}) {
  return http.post('/api/hid/macro/firmware', data);
}

// firmware key macro state
export function getFirmwareMacro() {
  return http.get('/api/hid/macro/firmware');
}

// cancel a running firmware key macro
export function cancelFirmwareMacro() {
  return http.delete('/api/hid/macro/firmware');
}
