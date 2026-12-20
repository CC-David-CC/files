import {audioTarget, MAX_AUDIO_INPUT_BYTES} from './audio-conversion.mjs';
import {copyNameError, prepareAudioCopy} from './audio-copy.mjs';
import {createCheckedCopy} from './checked-copy.mjs';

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

export function convertRecording(options) {
  const {createFFmpeg,output} = options;
  return createCheckedCopy(options,{
    available:typeof createFFmpeg === 'function',messages,formatFor:audioTarget,maxBytes:MAX_AUDIO_INPUT_BYTES,unsupported:'unsupported_audio',
    validNames:(name,destination,format)=>!copyNameError(name,format === 'flac' ? 'wav' : 'flac') &&
      !copyNameError(destination,format),
    async prepare({device,stage,stop,...context}) {
      const review = await prepareAudioCopy({...context,createFFmpeg,openConflictMirror:()=>({list:device})});
      if (review.validate(output)) stop('invalid_input');
      const info = await review.convert(phase=>stage(phase==='loading' ? 'unavailable' : 'unsupported_audio'));
      return {info,save:()=>review.save(output)};
    },
    summary:info=>({durationSeconds:info.frames/info.sampleRate,channels:info.channels,sampleRate:info.sampleRate,bits:info.bits})
  });
}
