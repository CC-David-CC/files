import {audioTarget} from './audio-conversion.mjs';
import {showAudioConversion} from './audio-dialog.mjs';
import {recordingReviews,presentRecording} from './audio-review.mjs';
import {createFileSearch} from './search.mjs';
import {SearchFiles} from './search-dialog.mjs';
import {reviewedFiles} from './reviewed-files.mjs';
import React, {useEffect, useRef, useState} from 'react';
import {createRoot} from 'react-dom/client';
import {FileBrowser, FileNavbar, FileToolbar, FileList, FileContextMenu, ChonkyActions, ChonkyIconName, CustomVisibilityState, defineFileAction} from '@samuelncui/chonky';
import {ChonkyIconFA} from '@samuelncui/chonky-icon-fontawesome';
import {createFilesController, createSyncedListingRefresh, createAccountFolderRefresh} from './controller.mjs';
import {createDeviceStatusReader, describeDeviceStatus, inspectDeviceStatus, unavailableStatus} from './device-status.mjs';
import {listingDisplay, rowGesture, retryOpenStatus} from './listing-state.mjs';
import {formatExactFileSize} from './file-size.mjs';
import './style.css';
export {createFilesController} from './controller.mjs';
const h = React.createElement;
const Upload = defineFileAction({id: 'webos_upload', button: {name: 'Upload', toolbar: false, contextMenu: true, icon: ChonkyIconName.upload}});
const NewFolder = defineFileAction({id: 'webos_new_folder', button: {name: 'New folder', toolbar: true, contextMenu: true, icon: ChonkyIconName.folder}});
const hasSingleFile = ({selectedFiles}) => selectedFiles.length === 1 && !selectedFiles[0].isDir;
const singleFileAction = {
  requiresSelection: true,
  customVisibility: state => hasSingleFile(state) ? CustomVisibilityState.Default : CustomVisibilityState.Disabled,
};
const Open = {
  ...ChonkyActions.OpenSelection,
  customVisibility: ({selectedFilesForAction}) => selectedFilesForAction.length === 1
    ? CustomVisibilityState.Default : CustomVisibilityState.Disabled,
  button: {...ChonkyActions.OpenSelection.button, name: 'Open', group: undefined},
};
const Rename = defineFileAction({id: 'webos_rename', ...singleFileAction, button: {name: 'Rename', toolbar: true, contextMenu: true, icon: ChonkyIconName.text}});
const Move = defineFileAction({id: 'webos_move', ...singleFileAction, button: {name: 'Move', toolbar: true, contextMenu: true, icon: ChonkyIconName.folder}});
const Download = defineFileAction({id: 'webos_download', ...singleFileAction, button: {name: 'Download', toolbar: true, contextMenu: true, icon: ChonkyIconName.download}});
const askable = item => item && !item.isDir && /\.(txt|md|docx)$/i.test(item.name);
const AskAIChat = defineFileAction({
  id: 'webos_ask_ai_chat', requiresSelection: true, fileFilter: askable,
  customVisibility: state => hasSingleFile(state) && askable(state.selectedFiles[0])
    ? CustomVisibilityState.Default : CustomVisibilityState.Disabled,
  button: {name: 'Ask AI Chat', toolbar: true, contextMenu: true, icon: ChonkyIconName.text},
});
const Convert = defineFileAction({
  id:'webos_convert_audio', requiresSelection:true,
  customVisibility:state=>hasSingleFile(state) && audioTarget(state.selectedFiles[0].id)
    ? CustomVisibilityState.Default : CustomVisibilityState.Disabled,
  button:{name:'Convert audio',toolbar:false,contextMenu:true}
});
const Share = defineFileAction({id: 'webos_share_copy', ...singleFileAction, button: {name: 'Share a copy', toolbar: true, contextMenu: true}});
const openWithAction = openChoices => defineFileAction({
  id:'webos_open_with', ...singleFileAction,
  customVisibility:state=>hasSingleFile(state) && openChoices(state.selectedFiles[0].id).length>1
    ? CustomVisibilityState.Default : CustomVisibilityState.Disabled,
  button:{name:'Open With…',toolbar:true,contextMenu:true}
});
const Remove = defineFileAction({id: 'webos_remove', requiresSelection: true, hotkeys: ['delete'], button: {name: 'Delete', toolbar: true, contextMenu: true, icon: ChonkyIconName.trash}});

function ask({title, value, validate, choices, description, fieldLabel = 'Name', danger = false, items, signal, selectDestination, confirmLabel, cancelLabel = 'Cancel', trustedSubmit = false}) {
  if (signal.aborted) return Promise.resolve(null);
  const dialog = document.createElement('dialog'), form = document.createElement('form'), heading = document.createElement('h2'), actions = document.createElement('div');
  const input = !choices && value !== undefined ? document.createElement('input') : null;
  let initialFocus = input;
  dialog.className = 'webos-files-dialog'; heading.textContent = title; heading.id = 'files-dialog-' + crypto.randomUUID(); dialog.setAttribute('aria-labelledby', heading.id);
  const cancel = document.createElement('button'), submit = document.createElement('button'); cancel.type = 'button'; cancel.textContent = cancelLabel; submit.type = 'submit'; submit.textContent = confirmLabel ?? (choices ? 'Open' : danger ? 'Delete' : 'Continue');
  if (choices) {
    const group = document.createElement('fieldset'), legend = document.createElement('legend');
    group.className = 'webos-files-app-choices';
    legend.textContent = fieldLabel;
    group.append(legend);
    for (const {id,label: text} of choices) {
      const label = document.createElement('label'), radio = document.createElement('input');
      radio.type = 'radio';
      radio.name = 'application';
      radio.value = id;
      if (!initialFocus) {
        radio.checked = true;
        initialFocus = radio;
      }
      label.append(radio, text);
      group.append(label);
    }
    form.append(group);
  } else if (input) {
    const label = document.createElement('label');
    label.textContent = fieldLabel;
    input.value = value;
    input.required = true; label.append(input); form.append(label);
    if (validate) {
      const check = () => input.setCustomValidity(validate(input.value));
      input.addEventListener('input', check);
      check();
    }
  }
  const browse = selectDestination ? document.createElement('button') : null;
  const pickerError = browse ? document.createElement('p') : null;
  if (browse) {
    browse.type = 'button';
    browse.textContent = 'Choose folder…';
    pickerError.hidden = true;
    pickerError.setAttribute('role', 'status');
    const summary = document.createElement('p');
    summary.setAttribute('aria-live', 'polite');
    summary.style.overflowWrap = 'anywhere';
    function preview() {
      const unchanged = input.value === value;
      submit.disabled = unchanged || !input.value.trim();
      summary.textContent = submit.disabled
        ? 'Choose a different folder or edit the path below.'
        : 'Move to My files → ' + input.value.split('/').join(' → ');
    }
    input.addEventListener('input', preview);
    form.prepend(browse, pickerError, summary);
    preview();
  }
  if (items) {
    const list = document.createElement('ul');
    for (const item of items) { const li = document.createElement('li'); li.textContent = item.name + (item.directory ? ' (folder)' : ''); list.append(li); }
    form.append(list);
    if (items.some(item => item.directory)) { const note = document.createElement('p'); note.textContent = 'Only empty folders can be deleted. Deletion stops if an item cannot be deleted.'; form.append(note); }
  }
  actions.append(cancel, submit);
  if (description) {
    const detail = document.createElement('p');
    detail.textContent = description;
    detail.id = heading.id + '-detail';
    dialog.setAttribute('aria-describedby', detail.id);
    form.prepend(detail);
  }
  form.prepend(heading); form.append(actions); dialog.append(form); document.body.append(dialog);
  return new Promise(resolve => {
    let done = false; const finish = result => { if (done) return; done = true; signal.removeEventListener('abort', abort); dialog.close(); dialog.remove(); resolve(result); };
    const abort = () => finish(null); signal.addEventListener('abort', abort, {once: true}); cancel.addEventListener('click', () => finish(null));
    if (trustedSubmit) {
      // A real click or keyboard activation of this button confirms the open.
      // Synthetic form submission cannot approve an app command.
      submit.addEventListener('click', event => {
        event.preventDefault();
        if (event.isTrusted && !submit.disabled) finish(true);
      });
    }
    form.addEventListener('submit', e => {
      e.preventDefault();
      if (submit.disabled || trustedSubmit) return;
      finish(choices ? new FormData(form).get('application') : (input ? input.value : true));
    });
    dialog.addEventListener('cancel', e => { e.preventDefault(); finish(null); });
    browse?.addEventListener('click', async () => {
      browse.disabled = true;
      pickerError.hidden = true;
      let destination;
      try { destination = await selectDestination(); }
      catch (error) {
        if (done) return;
        pickerError.textContent = error.message;
        pickerError.hidden = false;
      }
      if (done) return;
      browse.disabled = false;
      if (destination == null) {
        browse.focus();
        return;
      }
      input.value = destination;
      input.dispatchEvent(new Event('input'));
      (submit.disabled ? browse : submit).focus();
    });
    if (signal.aborted) return abort();
    try {
      dialog.showModal();
      (browse ?? initialFocus ?? cancel).focus();
      if (!browse && input) input.select();
    } catch { finish(null); }
  });
}

function useMirrorListing(openListing, directory, signal, temporary, recheck) {
  const [listing, setListing] = useState(null);
  const [deviceInfo, setDeviceInfo] = useState(null);
  const activeMirror = useRef(null);
  useEffect(() => {
    if (!openListing) return;
    let active = true, revision = 0, unsubscribe;
    const current = () => active && !signal.aborted;
    const refresh = async mirror => {
      const request = ++revision;
      try {
        const result = await mirror.list('/' + directory);
        if (active && !signal.aborted && request === revision) {
          setListing({directory, entries: result.entries});
        }
      } catch {
        if (active && !signal.aborted && request === revision) setListing(null);
      }
    };
    void openListing().then(mirror => {
      if (!current()) return;
      const checkStatus = temporary ? null : createDeviceStatusReader(mirror, current, setDeviceInfo);
      const changed = () => { void refresh(mirror); void checkStatus?.(); };
      unsubscribe = mirror.subscribe(changed);
      if (!temporary) activeMirror.current = mirror;
      changed();
    }).catch(() => {
      if (!current()) return;
      setListing(null);
      if (!temporary) setDeviceInfo(unavailableStatus());
    });
    return () => { active = false; activeMirror.current = null; unsubscribe?.(); };
  }, [openListing, directory, signal, temporary, recheck]);
  const mirror = listing?.directory === directory ? listing : null;
  return {mirror, deviceInfo, activeMirror};
}

function FilesView({controller, ready, execute, search, askAIChat, createFFmpeg, audioReview, version, commands, signal, downloads, onRefresh, onDirectoryChange, openChoices, resolveOpenChoices, pickMoveFolder, openConflictMirror, openTemporaryListing, temporary, darkMode}) {
  const OpenWith = React.useMemo(() => openWithAction(openChoices), [openChoices]);
  const [state, setState] = useState(controller.inspect), [message, setMessage] = useState(''), [pending, setPending] = useState(false), [dropActive, setDropActive] = useState(false);
  const [selectedPath, setSelectedPath] = useState(null);
  const [collision, setCollision] = useState(null);
  useEffect(() => setCollision(null), [state.directory]);
  const [recheck, setRecheck] = useState(0);
  const device = temporary ? null : openConflictMirror;
  const {mirror, deviceInfo, activeMirror} = useMirrorListing(
    temporary ? openTemporaryListing : device, state.directory, signal, temporary, recheck);
  const sync = device ? describeDeviceStatus(deviceInfo, mirror?.entries) : null;
  const conflicts = temporary ? [] : mirror?.entries.filter(item => item.status === 'conflict') ?? [];
  const [refreshRequest, setRefreshRequest] = useState(0);
  const refreshSynced = React.useMemo(() => createSyncedListingRefresh(execute, () => {
    if (!signal.aborted) setRefreshRequest(value => value + 1);
  }), [execute, signal, state.directory]);
  const browser = useRef(null), fileBrowser = useRef(null);
  const [revealPath, setRevealPath] = useState(null);
  const [searchSelection, setSearchSelection] = useState(null);
  const searchTarget = useRef(null);
  function revealSearch(file, trigger) {
    firstClick.current = null;
    setSelectedPath(null);
    setMessage('');
    searchTarget.current = file;
    // Remount the list once to drop a previous folder's local Chonky filter.
    // The normal Filter and navigation controls remain available.
    setSearchSelection(previous => ({file, trigger, key:(previous?.key ?? 0) + 1}));
  }
  useEffect(() => {
    if (!searchSelection) return;
    const {file, trigger} = searchSelection;
    const {path} = file;
    const parent = path.slice(0, Math.max(0, path.lastIndexOf('/')));
    if (state.directory !== parent) { searchTarget.current = null; return; }
    if (!state.entries.some(item => !item.directory && item.path === path)) return;
    let frame, attempts = 0;
    const show = () => {
      if (signal.aborted || controller.inspect().directory !== parent || searchTarget.current !== file) return;
      if (!fileBrowser.current?.getFileSelection().has(path)) fileBrowser.current?.revealFile(path);
      const row = [...browser.current.querySelectorAll('[role="listitem"][data-chonky-context-file-id]')]
        .find(item => item.dataset.chonkyContextFileId === path);
      if (row && fileBrowser.current?.getFileSelection().has(path)) {
        if (document.activeElement === trigger || document.activeElement === document.body) row.focus({preventScroll:true});
      } else if (++attempts < 12) frame = requestAnimationFrame(show);
    };
    frame = requestAnimationFrame(show);
    return () => cancelAnimationFrame(frame);
  }, [searchSelection, state.directory, controller, signal]);
  useEffect(() => {
    // Chonky ignores a reveal before its refreshed file map has mounted.
    // Only select the newly created row in the still-current folder.
    if (!revealPath || !state.entries.some(item => item.path === revealPath)) return;
    const frame = requestAnimationFrame(() => {
      if (!signal.aborted && controller.inspect().directory === state.directory) {
        fileBrowser.current?.revealFile(revealPath);
      }
      setRevealPath(null);
    });
    return () => cancelAnimationFrame(frame);
  }, [revealPath, state.entries, state.directory, controller, signal]);
  const firstClick = useRef(null);
  const [retryOpen, setRetryOpen] = useState(false);
  const upload = useRef(null), uploadTarget = useRef(null), taskActive = useRef(false);
  const [opening, setOpening] = useState(true);
  useEffect(() => {
    const unsubscribe = controller.subscribe(setState);
    // A fast first read can settle between render and subscription. An
    // authorization failure can also occur before the first busy event.
    const settled = () => {
      if (signal.aborted) return;
      setState(controller.inspect());
      setOpening(false);
    };
    ready.then(settled, settled);
    return unsubscribe;
  }, [controller, ready, signal]);
  useEffect(() => {
    if (!mirror || pending || state.busy || signal.aborted) return;
    const timer = setTimeout(() => {
      if (signal.aborted || taskActive.current) return;
      // A save in another app may finish after Files first lists this directory.
      // Use the normal permission and lifecycle checks. Never retry a write.
      void refreshSynced(controller.inspect(), mirror).catch(error => {
        if (!signal.aborted && error.name !== 'AbortError') setMessage('Could not update the folder. Select Refresh to retry.');
      });
    }, 120);
    return () => clearTimeout(timer);
  }, [controller, mirror, pending, refreshRequest, refreshSynced, signal, state.busy, state.revision]);
  // Report only the folder accepted by the controller, never a pending navigation.
  useEffect(() => {
    if (!signal.aborted) onDirectoryChange?.(state.directory);
  }, [onDirectoryChange, signal, state.directory]);
  useEffect(() => {
    // External files dropped outside an upload target must not navigate away
    // from the desktop. Internal Chonky movement remains disabled.
    const prevent = event => { if ([...event.dataTransfer?.types || []].includes('Files')) event.preventDefault(); };
    window.addEventListener('dragover', prevent); window.addEventListener('drop', prevent);
    return () => { window.removeEventListener('dragover', prevent); window.removeEventListener('drop', prevent); };
  }, []);
  // Chonky requires a nonempty ID. The UI-only root sentinel cannot collide
  // with a canonical account path, which never starts with a slash.
  const chain = [{id: '/', name: 'My files', isDir: true}]; let current = '';
  for (const part of state.directory.split('/').filter(Boolean)) { current += (current ? '/' : '') + part; chain.push({id: current, name: part, isDir: true}); }
  const files = state.entries.map(item => ({id: item.path, name: item.name, isDir: item.directory, size: item.directory ? undefined : item.bytes, draggable: false, droppable: false}));
  async function task(action, openingItem = false) {
    if (signal.aborted) return;
    if (taskActive.current || controller.inspect().busy) {
      if (openingItem) setRetryOpen(true);
      else setMessage('Wait for the current Files operation to finish, then try again.');
      return;
    }
    setRetryOpen(false);
    taskActive.current = true; setPending(true); setMessage(''); setCollision(null);
    try { await action(); }
    catch (error) { if (!signal.aborted) setMessage(error.message + (error.outcome === 'unknown' ? ' The server outcome is unknown; refresh before retrying.' : '')); }
    finally { taskActive.current = false; if (!signal.aborted) setPending(false); }
  }
  function keepBoth(item) {
    void task(async () => {
      const extension = item.directory ? 0 : Math.max(0, item.name.lastIndexOf('.'));
      const base = extension === 0 ? item.name : item.name.slice(0, extension);
      const name = await ask({title: 'Keep both versions of ' + item.name,
        fieldLabel: item.directory ? 'Name for the device folder' : 'Name for the device copy',
        description: item.directory
          ? 'Save the device folder under a new name. Account contents at the original path stay as they are.'
          : 'The account version stays as it is. Save the edits from this device under a new name in this folder.',
        value: base + (item.directory ? ' (device folder)' : ' (device copy)') + (extension === 0 ? '' : item.name.slice(extension)),
        confirmLabel: 'Keep both', signal});
      if (name === null || signal.aborted) return;
      await execute(item.directory ? 'keep-folder' : 'keep-both', {path: item.path.slice(1), name, expectedRevision: item.version});
      // The selected conflict row may disappear. Keep keyboard focus in Files.
      conflictFocus.current?.focus({preventScroll: true});
    });
  }
  function cancelDeletion(item) {
    void task(async () => {
      const confirmed = await ask({title: 'Cancel pending deletion of ' + item.name,
        description: item.directory
          ? 'Keep the account version. This cancels pending deletions for this folder and its contents on this device.'
          : 'Keep the account version. This cancels the pending deletion on this device.',
        confirmLabel: 'Cancel deletion', cancelLabel: 'Go back', signal});
      if (!confirmed || signal.aborted) return;
      await execute('cancel-delete', {path: item.path.slice(1), expectedRevision: item.version});
      conflictFocus.current?.focus({preventScroll: true});
    });
  }
  const conflictFocus = useRef(null);
  async function importFile(file, directory, name = file.name) {
    try {
      return await execute('import', {name, blob: new Blob([file]), expectedDirectory: directory});
    } catch (error) {
      if (!signal.aborted && error.outcome !== 'unknown' && !error.committed &&
          (error.status === 409 || /already exists/i.test(error.message)) &&
          controller.inspect().directory === directory) {
        setCollision({file, directory, name});
        throw Error('A file or folder with this name may already exist. Choose a different name or dismiss the conflict.');
      }
      throw error;
    }
  }
  function saveSeparately() {
    const {file, directory, name} = collision;
    void task(async () => {
      const entries = new Set(controller.inspect().entries.map(row => row.name));
      const dot = Math.max(0, name.lastIndexOf('.'));
      const stem = dot ? name.slice(0, dot) : name;
      const ext = dot ? name.slice(dot) : '';
      let proposed = stem + ' (copy)' + ext;
      for (let n = 2; entries.has(proposed); n++) proposed = stem + ' (copy ' + n + ')' + ext;
      const chosen = await ask({title: 'Save a separate copy', fieldLabel: 'New filename',
        value: proposed, confirmLabel: 'Save copy', signal,
        validate: value => !value.trim() || value.startsWith('.') || /[\\/]/.test(value)
          ? 'Enter a filename without a leading dot or a slash.'
          : entries.has(value) || value === name ? 'Choose an unused name.' : '',
        description: 'Keep ' + name + ' unchanged. Save the uploaded file in ' + (directory || 'My files') + ' under another name.'});
      if (signal.aborted) return;
      if (chosen === null) { setMessage('Copy cancelled. Choose Upload to select another file.'); return; }
      await importFile(file, directory, chosen);
    });
  }
  function uploadFiles(selected, directory) {
    if (!selected.length) { setMessage('No files selected.'); return; }
    void task(async () => {
      let completed = 0;
      try {
        for (const file of selected) {
          if (signal.aborted) return;
          if (file.size > 128 * 1024 * 1024) throw Error('Files are limited to 128 MiB.');
          setMessage('Uploading ' + (completed + 1) + ' of ' + selected.length + ': ' + file.name + '…');
          await importFile(file, directory); completed++;
        }
        if (!signal.aborted) setMessage('Saved ' + completed + (completed === 1 ? ' file' : ' files') + (temporary ? ' in this tab.' : ' to your account.'));
      } catch (error) { throw Object.assign(Error((completed ? completed + ' files saved before upload stopped. ' : '') + error.message), {outcome: error.outcome}); }
    });
  }
  function beginUpload() {
    if (taskActive.current || controller.inspect().busy || signal.aborted) { setMessage('Wait for the current Files operation to finish, then try again.'); return; }
    if (uploadTarget.current !== null) return;
    setCollision(null);
    uploadTarget.current = controller.inspect().directory;
    setMessage('Choose files to upload to ' + (uploadTarget.current || 'My files') + '.');
    try {
      if (typeof upload.current.showPicker === 'function') upload.current.showPicker();
      else upload.current.click();
    } catch (error) { uploadTarget.current = null; setMessage('Could not open the file picker: ' + error.message); }
  }
  useEffect(() => {
    const input = upload.current;
    const selected = () => {
      const files = [...input.files], directory = uploadTarget.current; input.value = ''; uploadTarget.current = null;
      if (directory === null) { setMessage('Choose Upload again in the destination folder.'); return; }
      uploadFiles(files, directory);
    };
    const cancelled = () => {
      // A picker owns only its waiting selection, never an import already
      // started by change. Ignore late notifications from a handled chooser.
      if (uploadTarget.current === null) return;
      uploadTarget.current = null;
      if (!taskActive.current) setMessage('Upload cancelled.');
    };
    // Listen to the native file-control events directly. React's normalized
    // cancel handler does not deliver this input's picker-cancellation event.
    input.addEventListener('change', selected); input.addEventListener('cancel', cancelled);
    return () => { input.removeEventListener('change', selected); input.removeEventListener('cancel', cancelled); };
  }, [controller, execute, signal]);
  const externalFiles = event => [...event.dataTransfer?.types || []].includes('Files');
  async function selected(event) {
    const items = event.state?.selectedFilesForAction || event.state?.selectedFiles || [];
    if (items.length !== 1) throw Error('Select one file or folder.');
    return await execute('snapshot', {path: items[0].id});
  }
  function openItem(item) {
    if (chain.some(folder => folder.id === item.id)) return execute('list', {path: item.id === '/' ? '' : item.id});
    // A server refresh may replace the file without changing its pathname.
    // Keep the search result's identity through the existing Open operation.
    const pinned = searchTarget.current;
    return execute('open', pinned?.path === item.id ? pinned : {path: item.id});
  }
  async function readCopy(item, review) {
    return execute('download', {path: item.path, expectedRevision: item.sha256, acceptedRevision: item.acceptedRevision}, review);
  }
  function downloadCopy(result) {
    if (signal.aborted) return;
    const url = URL.createObjectURL(new Blob([result.data])), link = document.createElement('a');
    link.href = url; link.download = result.name; link.hidden = true; document.body.append(link);
    const timer = setTimeout(() => { URL.revokeObjectURL(url); downloads.delete(url); }, 60000);
    downloads.set(url, timer);
    try { link.click(); setMessage('Download started: ' + result.name); } finally { link.remove(); }
  }
  const controllerSignal = signal;
  async function reviewShare(item, requested = false, review) {
    const signal = review?.signal ?? controllerSignal;
    const cancel = () => {
      if (!signal.aborted) setMessage('Sharing cancelled.');
      return {status: 'cancelled'};
    };
    const name = item.name, title = 'Share a copy of ' + name + '?';
    const folder = ['My files', ...item.path.split('/').slice(0, -1)].join(' → ');
    const intro = (requested ? 'An app command requested this copy.\n\n' : '') +
      'Send one saved copy from ' + folder + '. No later edits or folder access. ' +
      'You cannot recall a sent copy.';
    const download = async (reason, prepared) => {
      const ok = await ask({title, signal, confirmLabel: 'Download copy',
        description: intro + '\n\n' + reason + ' Download it to send with another app. In Files, the recipient chooses Upload.'});
      if (!ok || signal.aborted) return cancel();
      const result = prepared ?? await readCopy(item, review);
      if (signal.aborted) return cancel();
      downloadCopy(result);
      return {status: 'download-started'};
    };
    if (typeof navigator.share !== 'function' || typeof navigator.canShare !== 'function') {
      return download('This browser cannot share directly.');
    }
    if (requested && !await ask({title, signal, description: intro, confirmLabel: 'Prepare copy'})) return cancel();
    const result = await readCopy(item, review);
    if (signal.aborted) return cancel();
    if (document.querySelector('dialog[open]')) throw Error('Finish the current dialog first.');
    // Preparing the snapshot before the final button keeps device sharing in the user gesture.
    const types = {txt:'text/plain', csv:'text/csv', pdf:'application/pdf', jpg:'image/jpeg',
      jpeg:'image/jpeg', png:'image/png', webp:'image/webp', gif:'image/gif', mp3:'audio/mpeg', mp4:'video/mp4'};
    const extension = name.slice(name.lastIndexOf('.') + 1).toLowerCase();
    const type = Object.hasOwn(types, extension) ? types[extension] : 'application/octet-stream';
    const payload = {files: [new File([result.data], name, {type})]};
    let supported = false;
    try { supported = navigator.canShare(payload); } catch { /* Fall back to an explicit download choice. */ }
    if (!supported) return download('Device sharing is unavailable for this file.', result);
    const ok = await ask({title, signal, confirmLabel: 'Choose app…',
      description: intro + '\n\nChoose the app and recipient on this device.'});
    if (!ok || signal.aborted) return cancel();
    try {
      await navigator.share(payload);
      if (!signal.aborted) setMessage('Copy handed to this device. Check the receiving app for delivery.');
      return {status: 'handed-off'};
    } catch (error) {
      if (signal.aborted || error?.name === 'AbortError') return cancel();
      return download('The device did not confirm sharing. Check for delivery before sending again.', result);
    }
  }
  async function reviewOpen(item, requested, {signal, commandSignal, revision}) {
    const folder = ['My files', ...item.path.split('/').slice(0, -1)].join(' → ');
    const confirmed = await ask({title: 'Open ' + item.name + '?', confirmLabel: 'Open', signal, trustedSubmit: true,
      description: 'An app command requested this file from ' + folder + '. ' +
        (commandSignal ? 'Open the saved version in Text Editor or show the existing editor with its unsaved changes. ' : '') +
        'My files / ' + item.path + (Number.isSafeInteger(item.bytes) ? ' (' + item.bytes + ' bytes)' : '')});
    if (!confirmed || signal.aborted) return {status: 'cancelled'};
    const result = await execute('open', {path:item.path, expectedRevision:item.sha256, acceptedRevision:item.acceptedRevision},
      {signal, commandSignal, revision});
    signal.throwIfAborted();
    return {status:result.status, path:item.path};
  }
  async function reviewMove(item, requested = false, review) {
    const signal = review?.signal ?? controllerSignal;
    const selectDestination = pickMoveFolder && (async () => {
      const folder = await pickMoveFolder(signal);
      if (folder === null) return null;
      return folder === '/' ? item.name : folder.slice(1) + '/' + item.name;
    });
    const destination = await ask({title: 'Move ' + item.name, fieldLabel: 'Destination path in My files', value: item.path,
      selectDestination, confirmLabel: 'Move', signal,
      description: requested ? 'An app command requested this move. Choose a destination and confirm, or cancel.' : undefined});
    if (destination !== null && !signal.aborted) {
      focusFileList();
      try {
        return await execute('move', {path: item.path, destination, expectedRevision: item.sha256, acceptedRevision:item.acceptedRevision}, review);
      } catch (error) {
        if (error.outcome !== 'unknown') throw error;
        throw Error('Move unconfirmed. Use Check locations before trying again.', {cause:error});
      }
    }
    return {status: 'cancelled', committed: false};
  }
  useEffect(() => {
    if (!commands || signal.aborted) return;
    function available() {
      const current = controller.inspect();
      if (current.busy || current.disposed || taskActive.current || signal.aborted) throw Error('Wait for Files to finish.');
      return current;
    }
    const disclosed = reviewedFiles();
    const recordings = !temporary && createFFmpeg && audioReview ? recordingReviews(version) : undefined;
    let loading = true;
    const settled = () => { loading = false; };
    ready.then(settled, settled);
    const inspect = commands.register({
      id: 'inspect-folder', description: 'Search up to 50 visible names in the current Files folder. Returns a view revision for review-open, review-move and review-share.',
      parameters: {query: 'Optional part of the name, up to 120 characters'}
    }, async (args, context) => {
      context?.signal?.throwIfAborted();
      if (loading) throw Object.assign(Error('Opening Files. Please wait.'), {code:'FILES_LOADING'});
      recordings?.reset();
      const state = available();
      const result = disclosed.inspect(state, args);
      const approval = recordings && context?.signal && audioReview(context.signal);
      if (approval?.kind === 'list') {
        await recordings.capture(approval,result,state,context.signal);
        if (available().revision !== result.revision) throw Error('List the current folder again.');
      }
      return result;
    });
    const conversion = recordings && commands.register({
      id:'review-convert', description:'Show conversion choices for a listed WAV or FLAC recording.',
      parameters:{path:'Listed recording',revision:'Folder revision',format:'wav or flac'}
    }, async (args,context) => {
      const commandSignal = context?.signal;
      const approval = commandSignal && audioReview(commandSignal);
      if (!approval || document.querySelector('dialog[open]')) throw Error('Review the recording in Files.');
      const state = available();
      const expected = recordings.take(approval,args);
      disclosed.validate(state,{path:args.path,revision:args.revision});
      return presentRecording({approval,commandSignal,viewSignal:signal,present:options =>
        convertSelected(args.path,{...options,revision:state.revision,expected})});
    });
    function registerReview(id, description, review) {
      return commands.register({id, description,
        parameters: {path: 'Path returned by inspect-folder', revision: 'Current Files view revision'}
      }, async (args, context) => {
        const commandSignal = context?.signal;
        const signal = commandSignal ? AbortSignal.any([controllerSignal, commandSignal]) : controllerSignal;
        signal.throwIfAborted();
        const state = available();
        disclosed.validate(state, args, id === 'review-open' && !!commandSignal);
        if (document.querySelector('dialog[open]')) throw Error('Finish the current dialog first.');
        taskActive.current = true;
        setPending(true); setMessage(''); setCollision(null);
        try {
          const item = await execute('snapshot', {path: args.path}, {signal, revision:state.revision});
          if (signal.aborted || item.directory || item.path !== args.path || document.querySelector('dialog[open]')) throw Error('Files is no longer ready to review this item.');
          // Snapshot emits busy/idle transitions. Bind the dialog to the resulting view.
          const result = await review(item, true, {signal, commandSignal, revision:controller.inspect().revision});
          if (!result?.committed) signal.throwIfAborted();
          return result;
        } finally {
          taskActive.current = false;
          if (!controllerSignal.aborted) setPending(false);
        }
      });
    }
    const locations = commands.register({
      id:'check-locations', description:'Check the last interrupted move in this Files window. Reads both folders without retrying the move.',
      parameters:{}
    }, async args => {
      if (!args || typeof args !== 'object' || Array.isArray(args) || Object.keys(args).length) throw TypeError('Check locations takes no arguments.');
      available();
      const result = await execute('check-locations');
      // Do not return the destination chosen privately in the move dialog.
      return {outcome:result.outcome, sourcePresent:result.locations[0].present, destinationPresent:result.locations[1].present};
    });
    const open = temporary ? undefined : registerReview('review-open',
      'Ask the user to open a file from this folder in its default application.', reviewOpen);
    const move = registerReview('review-move', 'Ask the user to choose a folder and confirm a file move. A cancelled dialog changes nothing.', reviewMove);
    const share = registerReview('review-share', 'Ask the user to review a single saved copy. Only the user can choose a device app or start a download.', reviewShare);
    const status = device && commands.register({
      id: 'inspect-sync', description: 'Check pending changes, conflicts and the last sync check on this device. Read only.',
      parameters: {}
    }, args => inspectDeviceStatus(args, () => activeMirror.current, available));
    return () => { recordings?.reset(); conversion?.(); inspect(); locations(); open?.(); move(); share(); status?.(); };
  }, [commands, controller, execute, ready, signal, pickMoveFolder, temporary, device, activeMirror, createFFmpeg, audioReview, version]);
  function focusFileList() {
    // The selected row and its actions may disappear when the folder refreshes.
    const list = browser.current?.querySelector('[role="list"]') ?? browser.current;
    if (list) {
      list.tabIndex = -1;
      list.focus({preventScroll: true});
    }
  }
  function blockRowGesture(detail) {
    const gesture = rowGesture(state, controller.inspect(), pending || taskActive.current, detail, firstClick.current);
    firstClick.current = gesture.firstRevision;
    if (gesture.blocked && !taskActive.current) setMessage('');
    setRetryOpen(gesture.blocked);
    return gesture.blocked;
  }
  function captureRowClick(event) {
    // Chonky opens on the second click, before the browser's dblclick event.
    if (!event.target.closest?.('[role="listitem"][data-chonky-context-file-id]')) return;
    if (blockRowGesture(event.detail)) {
      event.preventDefault();
      event.stopPropagation();
    }
  }
  function openFocusedItem(event) {
    if (event.key !== 'Enter' || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const row = event.target;
    if (!row.matches?.('[role="listitem"][data-chonky-context-file-id]')) return;
    const item = files.find(file => file.id === row.dataset.chonkyContextFileId);
    if (!item) return;
    // Chonky's Enter opens the selection before checking the focused row.
    event.preventDefault();
    event.stopPropagation();
    if (event.repeat || blockRowGesture(0)) return;
    void task(() => {
      if (item.isDir) focusFileList();
      return openItem(item);
    }, true);
  }
  function convertSelected(path, review = {}) {
    return task(async () => {
      let saved;
      try {
        saved = await showAudioConversion({path, revision:state.revision, execute, inspect:controller.inspect,
          signal, createFFmpeg, temporary, openConflictMirror,
          reveal:setRevealPath,...review});
      } catch (error) {
        if (!review.signal?.aborted || signal.aborted) throw error;
        setMessage('Conversion review cancelled. No file was created.');
        return;
      }
      if (signal.aborted) return;
      if (saved) setMessage('Saved ' + saved.path + (temporary ? ' in this tab. Download it before leaving.' : '.'));
      else setMessage('Conversion cancelled. No copy was saved.');
    });
  }
  async function action(event) {
    if (event.id === ChonkyActions.ChangeSelection.id) {
      const paths = event.payload?.selection;
      setSelectedPath(paths?.size === 1 ? paths.values().next().value : null);
      return;
    }
    if (event.id === Convert.id) {
      const selection = event.state?.selectedFilesForAction ?? event.state?.selectedFiles;
      if (selection?.length === 1 && !selection[0].isDir) await convertSelected(selection[0].id);
      return;
    }
    if (event.id === Upload.id) { beginUpload(); return; }
    // Chonky's parent-arrow action already dispatches OpenFiles for the
    // breadcrumb parent. Handle that result once, not both notifications.
    if (![ChonkyActions.OpenFiles.id, NewFolder.id, Rename.id, Move.id, Remove.id, Download.id, AskAIChat.id, Share.id, OpenWith.id].includes(event.id)) return;
    await task(async () => {
      if (event.id === ChonkyActions.OpenFiles.id) {
        const item = event.payload?.targetFile || event.payload?.files?.[0];
        if (item) return openItem(item);
      }
      if (event.id === NewFolder.id) { const name = await ask({title: 'New folder', value: '', signal}); if (name !== null) await execute('mkdir', {name}); return; }
      if (event.id === OpenWith.id) {
        const selection = event.state?.selectedFiles || [];
        if (selection.length !== 1 || selection[0].isDir) throw Error('Select one file to open.');
        const item = await selected(event);
        const pinned = searchTarget.current;
        if (pinned?.path === item.path &&
            (pinned.expectedRevision !== item.sha256 || pinned.acceptedRevision !== item.acceptedRevision)) {
          throw Error('This file changed. Search again before opening.');
        }
        const choices = resolveOpenChoices ? await resolveOpenChoices(item) : openChoices(item.path);
        if (choices.length < 2 || signal.aborted) return;
        const opener = await ask({title:'Open '+item.name+' with',fieldLabel:'Application',choices,signal});
        if (opener !== null) await execute('open',{path:item.path,openWith:opener,expectedRevision:item.sha256,acceptedRevision:item.acceptedRevision});
        return;
      }
      if (event.id === Remove.id) {
        const selection = [...(event.state?.selectedFilesForAction || event.state?.selectedFiles || [])];
        if (!selection.length) throw Error('Select files or folders to delete.');
        const items = [];
        for (const item of selection) { items.push(await execute('snapshot', {path: item.id})); if (signal.aborted) return; }
        const title = temporary ? 'Delete the selected items from this tab?' : items.length === 1 ? 'Delete ' + items[0].name + ' from your account?' : 'Delete ' + items.length + ' items from your account?';
        if (await ask({title, items, danger: true, signal}) && !signal.aborted) {
          focusFileList();
          await execute('remove', {items: items.map(item => ({path: item.path, expectedRevision: item.sha256, acceptedRevision:item.acceptedRevision}))});
        }
        return;
      }
      const item = await selected(event); if (signal.aborted) return;
      if (event.id === Rename.id) {
        const name = await ask({title: 'Rename ' + item.name, value: item.name, confirmLabel: 'Rename', signal});
        if (name !== null && !signal.aborted) {
          focusFileList();
          await execute('rename', {path: item.path, name, expectedRevision: item.sha256, acceptedRevision:item.acceptedRevision});
        }
      }
      if (event.id === Move.id) await reviewMove(item);
      if (event.id === AskAIChat.id) {
        if (temporary || !askAIChat || item.directory || !askable(item) || !/^[a-f0-9]{64}$/.test(item.sha256))
          throw Error('Choose a text, Markdown or DOCX file in My files.');
        if (!askAIChat(item.path, item.sha256)) throw Error('Could not open AI Chat.');
        return;
      }
      if (event.id === Share.id) await reviewShare(item);
      if (event.id === Download.id) downloadCopy(await readCopy(item));
    }, event.id === ChonkyActions.OpenFiles.id);
  }
  // Resolve the visible name again after every listing. A removed entry or
  // a selection from another directory must never identify the next action.
  const selectedItem = selectedPath && files.find(file => file.id === selectedPath);
  const selectedSize = formatExactFileSize(selectedItem);
  const listing = listingDisplay(state, opening, pending);
  const retry = retryOpen && !state.error && !message && retryOpenStatus(state.busy || pending);
  const status = message || state.error || retry || (listing.loading ? 'Loading files…' :
    state.busy || pending ? (temporary ? 'Working…' : 'Working with the server…') :
    state.notice || (!state.hasListing ? 'Choose Refresh to load this folder.' :
    temporary ? 'Temporary files in this tab. Register to keep them before reloading or leaving.' : 'Showing account files from the server.'));
  return h('div', {className: 'webos-files-view',
    onDragEnterCapture: event => { if (!externalFiles(event)) return; event.preventDefault(); if (!taskActive.current && !controller.inspect().busy) setDropActive(true); },
    onDragOverCapture: event => { if (!externalFiles(event)) return; event.preventDefault(); event.dataTransfer.dropEffect = taskActive.current || controller.inspect().busy ? 'none' : 'copy'; },
    onDragLeaveCapture: event => { if (!event.currentTarget.contains(event.relatedTarget)) setDropActive(false); },
    onDropCapture: event => {
      if (!externalFiles(event)) return; event.preventDefault(); event.stopPropagation(); setDropActive(false);
      if ([...event.dataTransfer.items || []].some(item => item.kind === 'file' && item.webkitGetAsEntry?.()?.isDirectory)) { setMessage('Folder upload is not supported. Drop files instead.'); return; }
      uploadFiles([...event.dataTransfer.files || []], controller.inspect().directory);
    }},
    h('div', {className: 'webos-files-bar'}, h('strong', null, 'My files'), h('span', null, temporary ? 'This browser tab' : 'Account storage',
        sync && h('small', {className:'webos-files-sync-label'}, sync.label)),
      search && h(SearchFiles, {search, state, pending, reveal:revealSearch}),
      h('button', {type: 'button', disabled: state.busy || pending, onClick: () => task(async () => {
        try {
          await execute('list');
          if (!signal.aborted) await onRefresh?.();
        } finally {
          // Recheck device state even if the server list failed. Leave
          // queued edits and deletions to the existing background service.
          if (device && !signal.aborted) setRecheck(value => value + 1);
        }
      })}, 'Refresh')),
    state.recovery && h('section', {className:'webos-files-sync webos-files-recovery', 'aria-label':'Unconfirmed file change', tabIndex:0},
      h('div', {role:'status'},
        state.recovery.locations
          ? 'Last check by name only. Open the files to confirm their contents.'
          : 'File change unconfirmed. Check both locations before trying again.',
        state.recovery.locations?.map(({path, present}, index) =>
          h('div', {key:path}, index ? 'Destination · ' : 'Original · ', h('bdi', null, path), present ? ' · Found' : ' · Not listed'))),
      h('button', {type:'button', disabled:pending || state.busy,
        onClick:() => task(() => execute('check-locations'))}, 'Check locations'),
      h('button', {type:'button', disabled:pending || state.busy,
        onClick:() => { controller.dismissRecovery(); setMessage(''); focusFileList(); }}, 'Dismiss')),
    sync?.message && h('section', {className:'webos-files-sync', 'aria-label':'Changes on this device', 'aria-live':'polite', tabIndex:0},
      h('div', null, sync.message),
      sync.names.length > 0 && h('div', null, 'Waiting in this folder — ', sync.names.map((name, index) =>
        h('bdi', {key:name}, (index ? ', ' : '') + name)))),
    collision && !pending && !state.busy && collision.directory === state.directory &&
      h('div', {className: 'webos-files-collision'},
        h('span', {role: 'status'}, 'Upload stopped. Try a different name for ' + collision.name + '.'),
        h('button', {type: 'button', onClick: saveSeparately}, 'Save a separate copy…'),
        h('button', {type: 'button', onClick: () => { setCollision(null); setMessage('Upload cancelled.'); }}, 'Dismiss')),
    conflicts.length > 0 && h('section', {className: 'webos-files-conflicts', 'aria-label': 'Sync conflicts'},
      h('strong', null, 'Sync conflicts'),
      h('ul', null, conflicts.map(item => h('li', {key: item.path},
        h('span', null, item.name),
        h('button', {type: 'button', disabled: state.busy || pending,
          'aria-label': (item.deleted ? 'Cancel pending deletion of ' : 'Keep both versions of ') + item.name,
          onClick: () => item.deleted ? cancelDeletion(item) : keepBoth(item)}, item.deleted ? 'Cancel deletion' : 'Keep both'))))),
    h('input', {type: 'file', multiple: true, hidden: true, ref: upload, 'aria-label': 'Upload account files'}),
    h('div', {className: 'webos-files-browser', ref: browser, 'aria-busy': state.busy || pending || !!listing.loading, onClickCapture: captureRowClick, onKeyDownCapture: openFocusedItem},
      dropActive && h('div', {className: 'webos-files-drop-overlay', 'aria-hidden': true}, 'Drop files to upload to ' + (state.directory || 'My files')),
      h(FileBrowser, {key:searchSelection?.key, ref:fileBrowser, files, i18n: listing.i18n, folderChain: chain, onFileAction: action, darkMode,
        iconComponent: ChonkyIconFA, fileActions: [Upload, Open, NewFolder, OpenWith, Rename, Move, Download, ...(createFFmpeg ? [Convert] : []), ...(askAIChat && !temporary ? [AskAIChat] : []), Share, Remove], disableDefaultFileActions: [ChonkyActions.DeleteFiles.id], disableDragAndDrop: true, clearSelectionOnOutsideClick: false},
        h(FileNavbar),
        h('div', {className: 'webos-files-toolbar'}, h(FileToolbar, {layout: 'inline', totalFileCount: listing.totalFileCount}, h('button', {type: 'button', className: 'webos-files-upload', disabled: state.busy || pending, onClick: beginUpload},
          h(ChonkyIconFA, {icon: ChonkyIconName.upload}), 'Upload'))),
        h(FileList, {loading: listing.loading}), h(FileContextMenu))),
    h('div', {className: 'webos-files-status', role: 'status', tabIndex: -1, ref: conflictFocus},
      selectedItem && !selectedItem.isDir && createFFmpeg && audioTarget(selectedPath) &&
        h('button',{type:'button',className:'webos-files-convert',disabled:pending||state.busy,
          onClick:()=>convertSelected(selectedPath)},'Convert'),
      selectedItem && h('div', {className:'webos-files-selected'}, 'Selected ', h('bdi', null, selectedItem.name),
        selectedSize && h('span', {className:'webos-files-selected-size'}, ' · Size: ', selectedSize)),
      status));
}

export function mount({files, instanceId, sessionId, askAIChat, createFFmpeg, audioReview, commands, authority, authorize, openFile, activateFile, signal: parentSignal, onRefresh, onDirectoryChange, openChoices = () => [], resolveOpenChoices, pickMoveFolder, openConflictMirror, openTemporaryListing}) {
  const abort = new AbortController(), downloads = new Map(), element = document.createElement('div');
  const controller = createFilesController({files, instanceId, sessionId, authorize, openFile, activateFile, openConflictMirror, signal: abort.signal});
  element.className = 'webos-files';
  const root = createRoot(element);
  let disposed = false;
  const execute = (operation, args = {}, review) => controller.execute({instanceId, sessionId, operation, args}, authority, review);
  function dispose() { if (disposed) return; disposed = true; parentSignal?.removeEventListener('abort', dispose); abort.abort(); root.unmount(); controller.dispose(); for (const [url, timer] of downloads) { clearTimeout(timer); URL.revokeObjectURL(url); } downloads.clear(); element.remove(); }
  if (parentSignal?.aborted) { dispose(); throw new DOMException('Files startup cancelled.', 'AbortError'); }
  parentSignal?.addEventListener('abort', dispose, {once: true});
  const darkMode = getComputedStyle(document.documentElement).colorScheme === 'dark';
  // The account host retains a view with its own recovery control when
  // its first read fails. Retry still needs the current session's authority.
  const retry = () => execute('list');
  const ready = retry(); ready.catch(() => {});
  // A metadata read cannot use the regular snapshot operation here. Its
  // busy and idle notifications change the very revision being captured.
  async function version(path, state, commandSignal) {
    const check = () => {
      abort.signal.throwIfAborted();
      commandSignal.throwIfAborted();
      const view = controller.inspect();
      if (view.disposed || view.busy || !view.hasListing || view.revision !== state.revision ||
          view.directory !== state.directory || !view.entries.some(row => !row.directory && row.path === path)) {
        throw Error('Files changed. List the folder again.');
      }
    };
    check();
    if (await authorize(authority,Object.freeze({instanceId,sessionId,operation:'snapshot',
        directory:state.directory,path,destination:null})) !== true) throw Error('File inspection is unavailable.');
    check();
    const result = await files.version(path);
    check();
    return result;
  }
  const search = createFileSearch({files, instanceId, sessionId, authority, authorize, controller, execute, signal:abort.signal});
  root.render(h(FilesView, {controller, ready, execute, search, askAIChat, createFFmpeg, audioReview, version, commands, signal: abort.signal, downloads, onRefresh, onDirectoryChange, openChoices, resolveOpenChoices, pickMoveFolder, openConflictMirror, openTemporaryListing,
    temporary: files.temporary === true, darkMode}));
  const accountFolderChanged = files.temporary ? undefined :
    createAccountFolderRefresh(controller, execute, abort.signal);
  return Object.freeze({element, dispose, ready, retry, accountFolderChanged, inspect: controller.inspect, execute, requestClose: () => !controller.inspect().busy});
}
