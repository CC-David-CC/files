import {audioTarget,MAX_AUDIO_INPUT_BYTES} from './audio-conversion.mjs';

const invalid = 'List the current folder again before reviewing a recording.';
const safe = path => !/[:%?#\\\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069]/u.test(path) &&
  path.split('/').every(part => part && !part.startsWith('.'));

// In-memory metadata only. Never put versions, content hashes or authority
// handles on a command result. A new inspection replaces the whole page.
export function recordingReviews(version) {
  let page;
  function reset() { page = undefined; }
  async function capture(approval, listing, state, signal) {
    if (approval?.kind !== 'list' || !approval.token || !signal || !listing.entries.length) return;
    const candidates = listing.entries.filter(item => !item.directory && safe(item.path) && audioTarget(item.path));
    const current = page = {token:approval.token,revision:listing.revision,pins:new Map()};
    const end = performance.now() + 4500;
    let index = 0;
    async function worker() {
      while (current === page && index < candidates.length && performance.now() < end) {
        signal.throwIfAborted();
        const {path} = candidates[index++];
        const row = state.entries.find(item => !item.directory && item.path === path);
        if (!row || !Number.isSafeInteger(row.bytes) || row.bytes < 1 || row.bytes > MAX_AUDIO_INPUT_BYTES) continue;
        let value;
        try { value = await version(path, state, signal); }
        catch { continue; }
        if (value?.bytes === row.bytes && /^[a-f0-9]{64}$/.test(value.sha256) &&
            /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\.[1-9][0-9]{0,18}$/.test(value.acceptedRevision)) {
          current.pins.set(path, Object.freeze({sha256:value.sha256,bytes:value.bytes,acceptedRevision:value.acceptedRevision}));
        }
      }
    }
    await Promise.all(Array.from({length:Math.min(3,candidates.length)}, worker));
    signal.throwIfAborted();
    if (current !== page || !approval.accept([...current.pins.keys()])) throw Error(invalid);
  }
  function take(approval,args) {
    if (!args || typeof args !== 'object' || Array.isArray(args) || Object.keys(args).length !== 3 ||
        approval?.kind !== 'prepare' || !page || page.token !== approval.token ||
        page.revision !== args.revision || !page.pins.has(args.path) || approval.path !== args.path ||
        args.format !== approval.format || audioTarget(args.path) !== args.format) throw Error(invalid);
    const expected = page.pins.get(args.path);
    reset();
    return expected;
  }
  return {capture,take,reset};
}

// The caller controls the review until a visible Files dialog has taken over.
// No file operation is authorized by this transfer.
export function presentRecording({approval,commandSignal,viewSignal,present}) {
  const pending = new AbortController();
  const signal = AbortSignal.any([viewSignal,pending.signal]);
  const withdraw = () => pending.abort();
  commandSignal.throwIfAborted();
  viewSignal.throwIfAborted();
  commandSignal.addEventListener('abort',withdraw,{once:true});
  return new Promise((resolve,reject) => {
    let accepted = false;
    const detach = () => commandSignal.removeEventListener('abort',withdraw);
    const beforeShow = async () => {
      signal.throwIfAborted();
      if (!await approval.ready()) throw Error(invalid);
      signal.throwIfAborted();
    };
    const shown = () => {
      signal.throwIfAborted();
      if (accepted || !approval.accept()) throw Error(invalid);
      accepted = true;
      detach();
      resolve({status:'prepared'});
    };
    Promise.resolve().then(() => {
      signal.throwIfAborted();
      return present({signal,beforeShow,shown});
    }).then(() => {
      if (!accepted) reject(Error(invalid));
    },reject).finally(detach);
  });
}
