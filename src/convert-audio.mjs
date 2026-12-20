import {audioTarget, MAX_AUDIO_INPUT_BYTES} from './audio-conversion.mjs';
import {copyNameError, prepareAudioCopy} from './audio-copy.mjs';
import {createFilesController} from './controller.mjs';

export const descriptor = {
  id:'convert_audio',
  description:'Convert one short 16-bit PCM WAV or 16-bit FLAC recording to the other format in the browser. Supply the exact /workspace/ file path and a new filename in the same folder. Ask for any missing path or name. The original is preserved. Mono or stereo, up to 16 MiB input and 15 MiB decoded. No metadata is copied. Never automatically retry a save.',
  parameters:{type:'object',properties:{
    file:{type:'string',minLength:1,maxLength:2059,description:'Exact /workspace/ path ending in .wav or .flac.'},
    output:{type:'string',minLength:1,maxLength:255,description:'New filename only, ending in .flac for WAV input or .wav for FLAC input.'}
  },required:['file','output'],additionalProperties:false}
};

const messages = Object.freeze({
  invalid_input:'Give the exact /workspace/ path of a WAV or FLAC recording and a new filename with the opposite extension.',
  unavailable:'Audio conversion is unavailable. Check the recording and your connection in Files.',
  source_changed:'The original is missing or changed. Check the latest recording in Files.',
  device_conflict:'Finish syncing the recording and resolve any local conflicts in Files before converting.',
  unsupported_audio:'Choose a short 16-bit PCM WAV or 16-bit FLAC recording, mono or stereo, up to 16 MiB and 15 MiB decoded.',
  destination_exists:'That name is already in use. Choose a different filename in the same folder.',
  insufficient_storage:'There is not enough storage. Check the available space in Files.',
  cancelled:'Conversion stopped. Check the recording and your access in Files.',
  unconfirmed_save:'The new copy could not be verified. Check Files before doing anything else. Do not retry automatically.'
});

export function audioFailure(error) {
  try {
    const code = error?.code;
    if (typeof code === 'string' && Object.hasOwn(messages,code)) return messages[code];
  } catch {}
  return messages.unconfirmed_save;
}

const encoder = new TextEncoder();
const segment = part => part && !part.startsWith('.') && part.trim() === part && part.isWellFormed() &&
  encoder.encode(part).length <= 255 && !/[\\:%?#*\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069]/u.test(part);
const pin = value => typeof value === 'string' &&
  /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\.[1-9][0-9]{0,18}$/.test(value);
const matches = (value,expected) => value?.acceptedRevision === expected.acceptedRevision &&
  value.sha256 === expected.sha256 && value.bytes === expected.bytes;
const digest = async data => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',data)),
  b=>b.toString(16).padStart(2,'0')).join('');

// A private Files view belongs to just this invocation. Neither the controller,
// converted bytes, operation tokens nor storage versions reach the model.
export async function convertRecording(options) {
  let controller, signal, dispatched = false, reason = 'invalid_input';
  const stop = code => { reason = code; throw Error(messages[code]); };
  try {
    const {file,output,files,check,createFFmpeg,openConflictMirror} = options;
    if (options.signal instanceof AbortSignal) signal = options.signal;
    if (typeof file !== 'string' || !file.startsWith('/workspace/') || file.length > 2059) stop('invalid_input');
    const path = file.slice(11), parts = path.split('/'), format = audioTarget(path);
    const name = parts.at(-1), directory = parts.slice(0,-1).join('/');
    if (!format || !parts.every(segment) || copyNameError(name,format === 'flac' ? 'wav' : 'flac') ||
        copyNameError(output,format) || !segment(output)) stop('invalid_input');
    const destination = directory ? directory + '/' + output : output;
    if ([path,destination].some(p=>encoder.encode('/'+p).length>2048)) stop('invalid_input');

    reason = 'unavailable';
    if (!files || files.temporary || typeof files.check !== 'function' || typeof check !== 'function' ||
        !signal || typeof createFFmpeg !== 'function' ||
        typeof openConflictMirror !== 'function') stop(reason);
    // Files can recover an ordinary listing failure after a committed save.
    // Once this caller loses authority even a later refresh must stay stopped.
    let revoked = false;
    function guard() {
      if (revoked) stop('cancelled');
      try {
        signal.throwIfAborted();
        const allowed = check();
        if (allowed?.then) {
          Promise.resolve(allowed).catch(()=>{});
          stop('cancelled');
        }
        if (allowed === false) stop('cancelled');
        files.check();
        signal.throwIfAborted();
      } catch { revoked = true; stop('cancelled'); }
    }
    async function checked(action,code='unavailable') {
      guard();
      let value;
      try { value = await action(); }
      catch { guard(); stop(code); }
      guard();
      return value;
    }

    const version = () => checked(()=>files.version(path,{signal}),'source_changed');
    const {sha256,acceptedRevision,bytes} = await version() ?? {};
    if (typeof sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(sha256) || !pin(acceptedRevision) ||
        !Number.isSafeInteger(bytes)) stop('source_changed');
    if (bytes < 1 || bytes > MAX_AUDIO_INPUT_BYTES) stop('unsupported_audio');
    const expected = Object.freeze({sha256,acceptedRevision,bytes});
    const different = row => row.bytes!==undefined && row.bytes!==bytes ||
      row.acceptedRevision!==undefined && row.acceptedRevision!==acceptedRevision ||
      row.sha256!==undefined && row.sha256!==sha256;
    async function original() {
      if (!matches(await version(),expected)) stop('source_changed');
      return expected;
    }

    // The device mirror can have an unpublished edit or copy that is absent
    // from the server listing. Do not use a local file as the conversion input.
    async function device() {
      const mirror = await checked(openConflictMirror,'device_conflict');
      const listing = await checked(()=>mirror.list('/'+directory),'device_conflict');
      if (!Array.isArray(listing?.entries)) stop('device_conflict');
      const rows = listing.entries.filter(row=>row.path==='/'+path);
      const row = rows[0];
      if (rows.length>1 || row && (row.deleted || row.directory || row.status!=='synced' ||
          different(row))) stop('device_conflict');
      if (!row && typeof mirror.status==='function') {
        // Pending deletions can be absent from mirror listings. If we cannot
        // rule one out, leave the decision to the user in Files.
        const status = await checked(()=>mirror.status(),'device_conflict');
        if (status?.pending!==0 || status.conflicts!==0) stop('device_conflict');
      }
      if (listing.entries.some(row=>row.path==='/'+destination)) stop('destination_exists');
      return listing;
    }
    let token, converted, receipt;
    const target = {instanceId:crypto.randomUUID(),sessionId:crypto.randomUUID()};
    function authorize(candidate,request) {
      guard();
      if (!token || token!==candidate) return false;
      token = undefined;
      const {operation} = request;
      if (request.instanceId!==target.instanceId || request.sessionId!==target.sessionId ||
          operation!==candidate.operation) return false;
      const listing = operation==='list', saving = operation==='import';
      const pinned = operation==='download' || saving;
      return (listing || pinned || operation==='snapshot') &&
        request.directory===(listing ? '' : directory) && request.path===(listing ? directory : path) &&
        request.destination===(saving ? destination : null) && request.expectedRevision===(pinned ? sha256 : null) &&
        request.acceptedRevision===(pinned ? acceptedRevision : undefined);
    }

    const scoped = {
      check:guard,
      async list(folder) {
        if (folder!==directory) stop('invalid_input');
        const listing = await checked(()=>files.list(folder,{signal}));
        if (!Array.isArray(listing?.entries) || listing.complete===false) stop('unavailable');
        const rows = listing.entries.filter(row=>row.name===name);
        if (rows.length!==1 || rows[0].directory || rows[0].bytes!==bytes || different(rows[0])) stop('source_changed');
        if (!dispatched && listing.entries.some(row=>row.name===output)) stop('destination_exists');
        return listing;
      },
      async version(source) {
        if (source!==path) stop('invalid_input');
        return original();
      },
      async read(source) {
        if (source!==path) stop('invalid_input');
        return checked(()=>files.read(path,{signal}),'source_changed');
      },
      async write(dest,blob,previous,options) {
        if (dispatched || dest!==destination || previous!==null || !converted ||
            blob!==converted || options?.signal!==signal) stop('invalid_input');
        // The last mirror check can itself yield to a change of the source.
        // Recheck that pin and the caller before the single create-only write.
        await device();
        await original();
        guard();
        dispatched = true;
        let saved;
        try { saved = await files.write(destination,blob,null,{signal}); }
        catch (error) {
          if (!error?.committed && error?.outcome!=='unknown' && [409,507].includes(error?.status)) {
            dispatched = false;
            stop(error.status===409 ? 'destination_exists' : 'insufficient_storage');
          }
          stop('unconfirmed_save');
        }
        guard();
        if (!saved || saved.error || saved.outcome==='unknown' || saved.committed===false ||
            saved.path!==undefined && saved.path!==destination) stop('unconfirmed_save');
        receipt = Object.freeze({bytes:saved.bytes,sha256:saved.sha256,acceptedRevision:saved.acceptedRevision});
        return receipt;
      }
    };
    controller = createFilesController({...target,files:scoped,signal,authorize,openFile:()=>stop('invalid_input')});
    function execute(operation,args,review) {
      guard();
      if (operation==='import') {
        if (!review.convertedCopy || review.signal!==signal || args.name!==output ||
            args.expectedDirectory!==directory || !(args.blob instanceof Blob) || converted) stop('invalid_input');
        converted = args.blob;
      }
      token = Object.freeze({operation});
      return controller.execute({...target,operation,args},token,review);
    }
    await execute('list',{path:directory});
    reason = 'source_changed';
    const review = await prepareAudioCopy({path,expected,execute,inspect:controller.inspect,
      revision:controller.inspect().revision,signal,createFFmpeg,
      openConflictMirror:()=>({list:device})});
    if (review.validate(output)) stop('invalid_input');
    const info = await review.convert(stage=>{
      guard();
      reason = stage==='loading' ? 'unavailable' : 'unsupported_audio';
    });
    guard();
    reason = 'unavailable';
    const saved = await review.save(output);

    // Reopen the accepted bytes independently. A matching name or even the
    // same digest after a replacement does not identify the newly saved copy.
    if (saved.path!==destination || !pin(receipt?.acceptedRevision) || !receipt.acceptedRevision.endsWith('.1') ||
        receipt.acceptedRevision.split('.')[0]===acceptedRevision.split('.')[0]) stop('unconfirmed_save');
    const stored = await checked(()=>files.read(destination,{signal}));
    if (stored?.acceptedRevision!==receipt.acceptedRevision || stored.sha256!==receipt.sha256 ||
        !(stored.data instanceof Uint8Array) || stored.data.byteLength!==info.bytes ||
        await digest(stored.data)!==receipt.sha256) stop('unconfirmed_save');
    await original();
    if (!matches(await checked(()=>files.version(destination,{signal})),receipt)) stop('unconfirmed_save');
    guard();
    return Object.freeze({path:'/workspace/'+destination,format,durationSeconds:info.frames/info.sampleRate,
      bytes:info.bytes,channels:info.channels,sampleRate:info.sampleRate,bits:info.bits});
  } catch {
    const code = dispatched ? 'unconfirmed_save' : signal?.aborted ? 'cancelled' : reason;
    throw Object.assign(Error(messages[code]),{code,...(dispatched&&{outcome:'unknown'})});
  } finally { controller?.dispose(); }
}
