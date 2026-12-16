import {prepareAudioCopy} from './audio-copy.mjs';
import {formatExactFileSize} from './file-size.mjs';

const size = bytes => formatExactFileSize({size:bytes});
const stages = {
  checking:'Checking the recording…', loading:'Loading the audio converter…',
  converting:'Converting audio on this device…', verifying:'Checking the converted samples…'
};

// Both preparation and running the worker are read-only. Only a separate
// trusted click on Save new copy may create a file.
export async function showAudioConversion({temporary, reveal, beforeShow, shown, ...options}) {
  const lifetime = new AbortController();
  const signal = AbortSignal.any([lifetime.signal,options.signal]);
  const copy = await prepareAudioCopy({...options,signal});
  if (beforeShow) {
    await beforeShow();
    copy.check();
    if (document.querySelector('dialog[open]')) throw Error('Finish the current dialog first.');
  }
  signal.throwIfAborted();
  const dialog = document.createElement('dialog');
  dialog.className = 'webos-files-dialog webos-audio-dialog';
  function add(parent,tag,text) {
    const element = document.createElement(tag);
    if (text) element.textContent = text;
    parent.append(element);
    return element;
  }
  const title = add(dialog,'h2','Convert audio');
  title.id = 'audio-' + crypto.randomUUID();
  dialog.setAttribute('aria-labelledby',title.id);
  const source = add(dialog,'p','Original ');
  add(source,'bdi',copy.path);
  source.append(' · ' + size(copy.bytes));
  const target = add(dialog,'p',copy.format === 'wav' ? 'Output WAV · 16-bit PCM' : 'Output FLAC · 16-bit lossless');
  target.className = 'webos-audio-target';
  const detail = add(dialog,'p','Mono or stereo, 16-bit only. Up to 16 MiB per file and 15 MiB decoded. The sample rate stays the same. Tags are removed.');
  const label = add(dialog,'label','New filename');
  const field = add(label,'input');
  field.value = copy.suggested;
  field.spellcheck = false;
  field.autocomplete = 'off';
  const note = add(dialog,'p',temporary ?
    'Keep the original and save a copy in the same folder in this tab. Download it before ending the session.' :
    'Convert on this device. Save a new copy in the same account folder. The original stays unchanged.');
  const status = add(dialog,'p');
  status.setAttribute('role','status');
  const progress = add(dialog,'progress');
  progress.hidden = true;
  progress.setAttribute('aria-label','Conversion progress');
  const buttons = add(dialog,'div');
  const cancel = add(buttons,'button','Cancel');
  const submit = add(buttons,'button','Convert');
  let phase = 'ready', busy = false, saved = null, terminalError;
  function validate() {
    const error = copy.validate(field.value);
    field.setCustomValidity(error);
    field.setAttribute('aria-invalid',String(!!error));
    status.textContent = error || (phase === 'save' ? 'Ready to save. No file has been created yet.' : '');
    submit.disabled = !!error;
  }
  field.addEventListener('input',validate);
  validate();
  return new Promise((resolve,reject) => {
    function finish() {
      if (lifetime.signal.aborted) return;
      options.signal.removeEventListener('abort',finish);
      lifetime.abort();
      dialog.close();
      dialog.remove();
      if (terminalError) reject(terminalError);
      else resolve(saved);
    }
    function dismiss() {
      // Once a write starts its outcome must be reported before closing.
      if (!cancel.disabled) finish();
    }
    cancel.addEventListener('click',dismiss);
    dialog.addEventListener('cancel',event=>{event.preventDefault();dismiss();});
    options.signal.addEventListener('abort',finish,{once:true});
    // This control changes from Convert to Save and then Open. Consume one
    // activation per gesture, including when a fast operation refocuses it.
    // Fresh keyboard and accessibility activations have click detail zero.
    dialog.addEventListener('keydown',event=>{
      if (event.target !== field && event.repeat && (event.key === 'Enter' || event.key === ' ')) event.preventDefault();
    });
    submit.addEventListener('click',async event=>{
      if (!event.isTrusted || event.detail > 1 || busy || signal.aborted || submit.disabled || submit.hidden) return;
      busy = true;
      submit.disabled = field.disabled = true;
      progress.hidden = false;
      try {
        if (phase === 'ready') {
          status.textContent = 'Reading the original…';
          const info = await copy.convert(stage=>{status.textContent = stages[stage];});
          if (signal.aborted) return;
          detail.textContent = [info.channels === 1 ? 'Mono' : 'Stereo', info.sampleRate + ' Hz', size(info.bytes)].join(' · ');
          phase = 'save';
          submit.textContent = 'Save new copy';
          validate();
        } else if (phase === 'save') {
          cancel.disabled = true;
          status.textContent = 'Saving a new copy…';
          saved = await copy.save(field.value);
          if (signal.aborted) return;
          label.hidden = true;
          note.textContent = temporary ? 'Download this temporary copy before ending the session.' : 'Saved to your account.';
          status.textContent = 'Saved ' + saved.path + (saved.listed ? '' : '. Refresh Files to see the copy.');
          if (saved.listed) reveal(saved.path);
          phase = 'open';
          submit.textContent = 'Open copy';
          submit.hidden = !saved.listed;
          cancel.textContent = 'Done';
        } else {
          cancel.disabled = true;
          status.textContent = 'Opening the saved copy…';
          await copy.open();
          finish();
        }
      } catch (error) {
        if (signal.aborted) return;
        if (phase === 'open') {
          status.textContent = 'The copy was saved. Refresh Files and select it again to open it.';
          submit.hidden = true;
        } else {
          status.textContent = error.message;
          if (error.terminal) {
            terminalError = error;
            submit.hidden = true;
            cancel.textContent = 'Close';
          } else if (phase === 'save') {
            field.disabled = false;
            field.focus();
            field.select();
          }
        }
      } finally {
        busy = false;
        progress.hidden = true;
        cancel.disabled = false;
        field.disabled = !!saved || submit.hidden;
        submit.disabled = !saved && !!copy.validate(field.value);
        if (!signal.aborted && document.activeElement !== field) {
          (submit.hidden || submit.disabled ? cancel : submit).focus();
        }
      }
    });
    document.body.append(dialog);
    try {
      dialog.showModal();
      field.focus();
      field.setSelectionRange(0,field.value.lastIndexOf('.'));
      if (shown) {
        if (!dialog.open || !dialog.isConnected) throw Error('Could not show conversion options.');
        shown();
      }
    } catch (error) {
      reject(error);
      finish();
    }
  });
}
