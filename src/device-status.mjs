// Mirror counts cover this browser's changes across the whole account,
// including pending deletions that are omitted from visible folder listings.
// Raw sync errors can contain private paths. Return bounded categories only.
function category(error) {
  if (error == null || error === '') return null;
  if (typeof error !== 'string') return 'failed';
  // A path such as /offline.txt can appear before the actual failure.
  const detail = error.startsWith('Could not sync /') ? error.slice(error.lastIndexOf(': ') + 2) : error;
  if (/too many requests|rate limit/i.test(detail)) return 'busy';
  if (/quota exceeded|quotaexceeded|storage (?:is full|limit)|not enough space/i.test(detail)) return 'capacity';
  if (/offline|network error|failed to fetch|timed? out|networkerror/i.test(detail)) return 'connection';
  return 'failed';
}

export const unavailableStatus = () => ({pending:null, conflicts:null, lastSynced:null, error:'unavailable'});

async function readStatus(files) {
  const status = await files.status();
  if (!status || status.temporary || status.ephemeral ||
      !Number.isSafeInteger(status.pending) || status.pending < 0 ||
      !Number.isSafeInteger(status.conflicts) || status.conflicts < 0) return unavailableStatus();
  const time = status.lastSynced;
  const lastSynced = Number.isSafeInteger(time) && time > 0 && time <= Date.now() ? time : null;
  return {pending:status.pending, conflicts:status.conflicts, lastSynced, error:category(status.error)};
}

// Reading account totals scans the device index. Collapse bursts of changes
// into one trailing read and discard replies after navigation or disposal.
export function createDeviceStatusReader(files, current, publish) {
  let running = false, again = false;
  return async function refresh() {
    if (!current()) return;
    if (running) { again = true; return; }
    running = true;
    try {
      do {
        again = false;
        const info = await readStatus(files).catch(unavailableStatus);
        if (current() && !again) publish(info);
      } while (current() && again);
    } finally { running = false; }
  };
}

// Only use a mirror already opened by the Files view. Opening a new account
// context here could start a background sync, including pending deletions.
export async function inspectDeviceStatus(args, currentMirror, available) {
  if (!args || typeof args !== 'object' || Array.isArray(args) || Object.keys(args).length) {
    throw TypeError('Inspect sync takes no arguments.');
  }
  available();
  const files = currentMirror();
  if (!files || files.temporary || files.ephemeral) throw Error('Device status is unavailable. Refresh Files and try again.');
  const result = await readStatus(files).catch(unavailableStatus);
  available();
  if (files !== currentMirror()) throw Error('Files changed. Check again.');
  return result;
}

const errors = {
  busy:'Account storage is busy. Wait a moment, then choose Refresh.',
  capacity:'Sync ran out of storage. Check available space, then choose Refresh.',
  connection:'Sync could not reach your account. Reconnect, then choose Refresh.',
  failed:'The last sync failed. Choose Refresh to check again.',
  unavailable:'Device status is unavailable. Choose Refresh to try again.'
};

export function describeDeviceStatus(info, entries = []) {
  const names = entries.filter(item => !item.deleted && item.status === 'pending').map(item => item.name);
  const here = entries.filter(item => item.status === 'conflict').length;
  // Status and directory snapshots can finish in either order. Never imply
  // that a visible pending change or conflict has already been resolved.
  const pending = Math.max(info?.pending ?? 0, names.length);
  const conflicts = Math.max(info?.conflicts ?? 0, here);
  const counts = [], advice = [];
  if (pending) {
    counts.push(pending + ' pending');
    advice.push('Changes on this device still need confirmation from your account.');
  }
  if (conflicts) {
    counts.push(conflicts + (conflicts === 1 ? ' conflict' : ' conflicts'));
    if (conflicts > here) advice.push('Open the affected folders to review conflicts.');
  }
  if (info?.error) advice.push(errors[info.error]);
  if (pending || info?.error) advice.push('Keep this browser open.');
  if (pending || conflicts) advice.push('Downloads and sharing use the account copy.');
  let label = counts.join(' · ');
  if (!label && info?.error) label = 'Sync needs attention';
  if (!label && info?.lastSynced) {
    const when = new Date(info.lastSynced).toLocaleString(undefined, {dateStyle:'short', timeStyle:'short'});
    label = 'Checked ' + when;
  }
  return {label:label || (info ? 'No completed check yet' : 'Checking sync…'), message:advice.join(' '), names};
}
