// Files owns selection, revision checks and saving. This module has no storage access.
export const MAX_AUDIO_INPUT_BYTES = 16 * 1024 * 1024;
export const MAX_AUDIO_OUTPUT_BYTES = 16 * 1024 * 1024;
const MAX_PCM = 15 * 1024 * 1024;
const rates = new Set([8000,11025,12000,16000,22050,24000,32000,44100,48000,88200,96000]);
const unsupported = 'Choose a 16-bit PCM WAV or 16-bit FLAC file with one or two channels at a standard sample rate.';
const damaged = 'The audio file is incomplete or damaged. Choose another recording.';
const mismatch = 'The converted samples could not be verified. No file was saved.';
function requireAudio(condition, message = damaged) {
  if (!condition) throw new Error(message);
}

export function audioTarget(path) {
  if (typeof path !== 'string' || /[\\:\u0000-\u001f\u007f]/.test(path) ||
      path.split('/').some(part => !part || part === '.' || part === '..')) return null;
  if (/[^/]\.wav$/i.test(path)) return 'flac';
  if (/[^/]\.flac$/i.test(path)) return 'wav';
  return null;
}

function pcm(format, channels, sampleRate, frames) {
  requireAudio((channels === 1 || channels === 2) && rates.has(sampleRate), unsupported);
  requireAudio(Number.isSafeInteger(frames) && frames > 0);
  requireAudio(frames * channels * 2 <= MAX_PCM, 'Choose a shorter recording. Decoded audio must fit in 15 MiB.');
  return {format, channels, sampleRate, frames, bits:16};
}

function wave(view) {
  const size = view.byteLength;
  requireAudio(size >= 44 && view.getUint32(0) === 0x52494646 && view.getUint32(8) === 0x57415645, unsupported);
  requireAudio(view.getUint32(4,true) === size - 8);
  let channels, rate, offset, length;
  for (let i = 12, count = 0; i < size; count++) {
    requireAudio(count < 64 && i + 8 <= size);
    const id = view.getUint32(i), n = view.getUint32(i+4,true), p = i + 8;
    i = p + n + (n & 1);
    requireAudio(i <= size);
    if (id === 0x666d7420) { // fmt
      requireAudio(!channels && n >= 16);
      channels = view.getUint16(p+2,true);
      rate = view.getUint32(p+4,true);
      const codec = view.getUint16(p,true);
      requireAudio(view.getUint16(p+14,true) === 16 && (channels === 1 || channels === 2), unsupported);
      requireAudio(view.getUint32(p+8,true) === rate * channels * 2 && view.getUint16(p+12,true) === channels * 2);
      if (codec === 0xfffe) {
        // WAVEFORMATEXTENSIBLE, valid bits, canonical mono/stereo layout and PCM subtype.
        requireAudio(n === 40 && view.getUint16(p+16,true) === 22 && view.getUint16(p+18,true) === 16 &&
          view.getUint32(p+20,true) === (channels === 1 ? 4 : 3) &&
          [0x01000000,0x00001000,0x800000aa,0x00389b71].every((word,j) => view.getUint32(p+24+j*4) === word), unsupported);
      } else {
        requireAudio(codec === 1 && (n === 16 || n === 18 && view.getUint16(p+16,true) === 0), unsupported);
      }
    } else if (id === 0x64617461) { // data
      requireAudio(channels && !offset && n > 0);
      offset = p;
      length = n;
    } else {
      // Only discard padding and descriptive INFO. Never pass nested chunks to the decoder.
      requireAudio(id === 0x4a554e4b || id === 0x4c495354 && n >= 4 && view.getUint32(p) === 0x494e464f, unsupported);
    }
  }
  requireAudio(offset);
  return {info:pcm('wav', channels, rate, length / (channels * 2)), offset, length};
}

function flac(view) {
  const size = view.byteLength;
  requireAudio(size >= 50 && view.getUint32(0) === 0x664c6143, unsupported);
  requireAudio((view.getUint32(4) & 0x7fffffff) === 34);
  const min = view.getUint16(8), max = view.getUint16(10);
  requireAudio(min >= 16 && max >= min);
  const header = view.getUint32(18);
  requireAudio(((header >>> 4) & 31) === 15, unsupported);
  const info = pcm('flac', 1 + ((header >>> 9) & 7), header >>> 12,
    (header & 15) * 4294967296 + view.getUint32(22));
  const digest = Array.from(new Uint8Array(view.buffer,view.byteOffset+26,16),
    b => b.toString(16).padStart(2,'0')).join('');
  requireAudio(!/^0+$/.test(digest), 'This FLAC has no sample checksum. Choose a FLAC with a checksum or a PCM WAV.');
  let offset = 42, last = view.getUint8(4) & 128;
  for (let count = 0; !last; count++) {
    requireAudio(count < 64 && offset + 4 <= size);
    const block = view.getUint32(offset);
    last = block >>> 31;
    // Padding, seek tables and comments are discarded before parsing by FFmpeg.
    requireAudio([1,3,4].includes((block >>> 24) & 127), unsupported);
    offset += 4 + (block & 0xffffff);
  }
  requireAudio(offset + 8 <= size && (view.getUint16(offset) & 0xfffe) === 0xfff8);
  return {info, offset, digest};
}

function parse(input, format) {
  requireAudio(input instanceof Uint8Array && input.byteLength > 0, unsupported);
  requireAudio(input.byteLength <= MAX_AUDIO_INPUT_BYTES, 'Choose a file of 16 MiB or less.');
  const view = new DataView(input.buffer,input.byteOffset,input.byteLength);
  requireAudio(format === 'wav' || format === 'flac', unsupported);
  return format === 'wav' ? wave(view) : flac(view);
}

export function inspectAudio(input, format) {
  return parse(input,format).info;
}

// Rebuild one canonical stream so metadata (including embedded pictures and
// external references) can neither reach the demuxer nor follow the copy.
function stripped(input, parsed) {
  const {offset, length, info} = parsed;
  if (info.format === 'flac') {
    const clean = new Uint8Array(42 + input.length - offset);
    clean.set(input.subarray(0,42));
    clean[4] = 128;
    clean.set(input.subarray(offset),42);
    return clean;
  }
  const clean = new Uint8Array(44 + length), view = new DataView(clean.buffer);
  const stride = info.channels * 2;
  view.setUint32(0,0x52494646);
  view.setUint32(4,length+36,true);
  view.setUint32(8,0x57415645);
  view.setUint32(12,0x666d7420);
  view.setUint32(16,16,true);
  view.setUint16(20,1,true);
  view.setUint16(22,info.channels,true);
  view.setUint32(24,info.sampleRate,true);
  view.setUint32(28,info.sampleRate*stride,true);
  view.setUint16(32,stride,true);
  view.setUint16(34,16,true);
  view.setUint32(36,0x64617461);
  view.setUint32(40,length,true);
  clean.set(input.subarray(offset,offset+length),44);
  return clean;
}

// Worker disposal interrupts an in-flight exec. Also bound a stalled module
// import or worker boot, where there might not yet be a tool to dispose.
function cancellable(promise, signal, late) {
  return new Promise((resolve,reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener('abort',abort,{once:true});
    if (signal.aborted) abort();
    Promise.resolve(promise).then(value => {
      signal.removeEventListener('abort',abort);
      if (signal.aborted) late?.(value);
      else resolve(value);
    }, error => {
      signal.removeEventListener('abort',abort);
      reject(error);
    });
  });
}

export async function convertAudio({input,format,createFFmpeg,signal:caller,onStage}) {
  const timeout = AbortSignal.timeout(150000);
  const signal = caller ? AbortSignal.any([caller,timeout]) : timeout;
  function check() {
    if (caller?.aborted) throw new DOMException('Conversion cancelled.', 'AbortError');
    requireAudio(!timeout.aborted, 'Conversion took too long. Try a shorter recording.');
  }
  function stage(label) {
    check();
    onStage?.(label);
    check();
  }
  stage('checking');
  requireAudio(format === 'wav' || format === 'flac', unsupported);
  const source = format === 'flac' ? 'wav' : 'flac';
  const parsed = parse(input,source);
  const clean = stripped(input,parsed);
  let tool;
  function close() {
    const instance = tool;
    tool = undefined;
    instance?.dispose();
  }
  async function run(bytes, from, to) {
    check();
    const inputName = 'source.' + from, outputName = 'copy.' + to;
    // from/to are private constants. Do not accept paths, codecs or extra options.
    const args = ['-xerror','-noauto_conversion_filters','-protocol_whitelist','file',
      '-err_detect','explode','-f',from,'-i',inputName,'-map','0:a:0','-map_metadata','-1',
      '-bitexact','-c:a',to === 'flac' ? 'flac' : 'pcm_s16le',
      '-fs',String(MAX_AUDIO_OUTPUT_BYTES),'-f',to,outputName];
    let data;
    try {
      data = await cancellable(tool.run({input:bytes,inputName,outputName,args,timeout:60000}),signal);
    } catch {
      check();
      throw new Error('Conversion failed. Check that the recording is complete and try a smaller file.');
    }
    check();
    requireAudio(data instanceof Uint8Array && data.length && data.length <= MAX_AUDIO_OUTPUT_BYTES, mismatch);
    return data;
  }
  try {
    stage('loading');
    try {
      tool = await cancellable(createFFmpeg(),signal,instance => instance.dispose());
    } catch {
      check();
      throw new Error('Audio conversion could not load. Reopen Files and try again.');
    }
    stage('converting');
    const output = await run(clean,source,format);
    stage('verifying');
    const result = parse(output,format);
    for (const field of ['frames','channels','sampleRate']) {
      requireAudio(parsed.info[field] === result.info[field], mismatch);
    }
    const copy = stripped(output,result);
    if (format === 'flac') {
      const decoded = await run(copy,'flac','wav');
      const restored = stripped(decoded,parse(decoded,'wav'));
      requireAudio(clean.length === restored.length, mismatch);
      for (let i=0; i<clean.length; i++) requireAudio(clean[i] === restored[i], mismatch);
    } else {
      // STREAMINFO stores the MD5 of the uncompressed interleaved LE samples.
      const checksum = await run(copy,'wav','md5');
      requireAudio(new TextDecoder().decode(checksum).trim() === 'MD5=' + parsed.digest, mismatch);
    }
    return copy;
  } finally {
    close();
  }
}
