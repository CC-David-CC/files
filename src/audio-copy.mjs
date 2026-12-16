import {audioTarget, convertAudio, inspectAudio, MAX_AUDIO_INPUT_BYTES} from './audio-conversion.mjs';

const changed = 'The original changed. Refresh Files and select it again.';
const checkFolder = 'The save could not be verified. Check the folder before trying again.';
const collision = 'That name is already in use. Enter a different filename.';
const unsafe = /[\\/:%?#\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]/u;
const pin = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\.[1-9][0-9]{0,18}$/;
const digest = async data => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',data)),
  b => b.toString(16).padStart(2,'0')).join('');

export function copyNameError(name, format) {
  if (typeof name !== 'string' || unsafe.test(name) || name.startsWith('.') ||
      name.trim() !== name || new TextEncoder().encode(name).length > 255) {
    return 'Enter a short filename without a folder, leading dot or surrounding spaces.';
  }
  if (!name.toLowerCase().endsWith('.' + format) || !name.slice(0,-format.length-1).trim()) {
    return 'Enter a filename ending in .' + format + '.';
  }
  return '';
}

// Keep the source pin and converted bytes private to this single review.
// A folder revision alone cannot identify a file replaced at the same path.
export async function prepareAudioCopy({path, revision, execute, inspect, signal, createFFmpeg, openConflictMirror, expected}) {
  const initial = inspect();
  const row = initial.entries.find(item => item.path === path && !item.directory);
  const format = audioTarget(path);
  if (!format || !row || typeof createFFmpeg !== 'function' || unsafe.test(row.name)) {
    throw Error('Select one WAV or FLAC recording.');
  }
  const {directory} = initial;
  const full = name => directory ? directory + '/' + name : name;
  function current() {
    signal.throwIfAborted();
    const state = inspect();
    if (!state.hasListing || state.disposed || state.busy || state.directory !== directory ||
        state.revision !== revision) throw Error('The folder changed. Select the recording again.');
    return state;
  }
  async function run(operation,args,convertedCopy=false) {
    current();
    try {
      return await execute(operation,args,{signal,revision,convertedCopy});
    } finally {
      revision = inspect().revision;
    }
  }
  async function checkDevice(destination) {
    if (!openConflictMirror) return;
    const mirror = await openConflictMirror();
    const folder = await mirror.list('/' + directory);
    current();
    for (const item of folder.entries) {
      if (item.path === '/' + path && (item.status !== 'synced' || item.deleted)) {
        throw Error('Finish syncing the original or resolve its conflict before converting.');
      }
      if (destination && item.path === '/' + destination) throw Error(collision);
    }
  }
  const source = await run('snapshot',{path});
  if (expected && (source.acceptedRevision !== expected.acceptedRevision ||
      source.sha256 !== expected.sha256 || source.bytes !== expected.bytes)) throw Error(changed);
  if (!pin.test(source.acceptedRevision) || !/^[0-9a-f]{64}$/.test(source.sha256) ||
      source.bytes !== row.bytes || source.path !== path || source.directory) throw Error(changed);
  if (source.bytes > MAX_AUDIO_INPUT_BYTES) throw Error('Choose a recording of 16 MiB or less.');
  const binding = {path,expectedRevision:source.sha256,acceptedRevision:source.acceptedRevision};
  const names = new Set(initial.entries.map(item=>item.name));
  const stem = row.name.slice(0,row.name.lastIndexOf('.'));
  let suggested = stem + '.' + format;
  for (let i=1; names.has(suggested); i++) suggested = stem + ' (' + i + ').' + format;
  const validate = name => copyNameError(name,format) ||
    (new TextEncoder().encode('/' + full(name)).length > 2048 ? 'Choose a shorter filename.' : names.has(name) ? collision : '');
  let output, saved, active = false, finished = false;
  async function once(action) {
    if (active || finished) throw Error('This conversion has already been handled.');
    active = true;
    try { return await action(); } finally { active = false; }
  }
  async function verify() {
    const item = await run('snapshot',{path});
    if (item.acceptedRevision !== source.acceptedRevision || item.sha256 !== source.sha256 ||
        item.bytes !== source.bytes) throw Error(changed);
  }
  return Object.freeze({path, format, suggested, validate, bytes:source.bytes,check:()=>{current();},
    convert: onStage => once(async () => {
      if (output) throw Error('The copy is already ready to save.');
      await checkDevice();
      // The authoritative read checks both SHA and the accepted revision.
      // Reject edits even when another copy has identical bytes.
      const file = await run('download',binding).catch(error => {
        if (error.message.includes('before downloading')) throw Error(changed);
        throw error;
      });
      if (file.data.byteLength !== source.bytes || await digest(file.data) !== source.sha256) throw Error(changed);
      current();
      const data = await convertAudio({input:file.data,format,signal,createFFmpeg,onStage});
      await verify();
      const hash = await digest(data);
      current();
      output = {blob:new Blob([data],{type:'audio/' + format}),hash};
      return {...inspectAudio(data,format),bytes:data.length};
    }),
    save: name => once(async () => {
      current();
      if (!output) throw Error('Convert the recording before saving.');
      const problem = validate(name);
      if (problem) throw Error(problem);
      const destination = full(name);
      await checkDevice(destination);
      current();
      let receipt;
      try {
        receipt = await run('import',{...binding,expectedDirectory:directory,name,blob:output.blob},true);
      } catch (error) {
        if (error.outcome !== 'unknown' && !error.committed && error.status === 409) {
          names.add(name);
          throw Error(collision);
        }
        finished = true;
        const message = error.message === changed ? changed : error.status === 507
          ? 'There is not enough storage. Free some space before trying again.' : checkFolder;
        throw Object.assign(Error(message),{terminal:true});
      }
      if (!receipt?.committed || receipt.path !== destination || receipt.sha256 !== output.hash ||
          receipt.bytes !== output.blob.size || !pin.test(receipt.acceptedRevision)) {
        finished = true;
        throw Object.assign(Error(checkFolder),{terminal:true});
      }
      output = null;
      saved = {path:destination,expectedRevision:receipt.sha256,acceptedRevision:receipt.acceptedRevision};
      return {path:destination,listed:current().entries.some(e=>e.path===destination && !e.directory)};
    }),
    open: () => once(async () => {
      if (!saved) throw Error('Save the new copy before opening it.');
      finished = true;
      await run('open',saved,true);
    })
  });
}
