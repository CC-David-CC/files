function confirmsSnapshot(receipt, snapshot) {
  if (receipt?.representation === 'generated') {
    return receipt.uploadSHA256 === snapshot.sha256 && receipt.uploadBytes === snapshot.data.size &&
      typeof receipt.acceptedRevision === 'string' && /^[0-9a-f]{64}$/.test(receipt.sha256);
  }
  return receipt?.sha256 === snapshot.sha256;
}

/** Per-instance browsing state over a shared server-authoritative file service. */
export function createFilesController({files, instanceId, sessionId, authorize, openFile, activateFile = () => false, openConflictMirror, signal}) {
  if (!files || !instanceId || !sessionId || typeof authorize !== 'function' || typeof openFile !== 'function' || typeof activateFile !== 'function') throw TypeError('Explicit Files dependencies and target identities required.');
  let directory = '', entries = [], hasListing = false, busy = false, disposed = false, error = '', notice = '', revision = 0;
  let interrupted = null, observations = null;
  const folderOf = value => value.slice(0, Math.max(0, value.lastIndexOf('/')));
  const listeners = new Set();
  const check = () => { if (disposed) throw new DOMException('Files view closed.', 'AbortError'); files.check(); };
  const path = value => {
    if (typeof value !== 'string' || value.length > 2048 || value.startsWith('/') || value.endsWith('/') || value.split('/').some(part => !part || part === '.' || part === '..' || part.startsWith('.') || /[\0\\]/.test(part))) throw TypeError('Canonical account path required.');
    return value;
  };
  const inspect = () => ({instanceId, sessionId, directory, entries: structuredClone(entries), hasListing, busy, disposed, error, notice, revision,
    ...(interrupted && {recovery:{pending:true, locations:structuredClone(observations)}})});
  const emit = () => { revision++; const s = inspect(); for (const listener of [...listeners]) listener(s); };
  const entry = value => { const p = path(value), found = entries.find(item => item.path === p); if (!found) throw Error('Refresh and select a file in this folder.'); return found; };
  function revisionOptions(acceptedRevision) {
    if (acceptedRevision === undefined) return [];
    if (typeof acceptedRevision !== 'string' ||
        !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\.[1-9][0-9]{0,18}$/.test(acceptedRevision)) {
      throw TypeError('Invalid accepted file revision.');
    }
    return [{previousRevision:acceptedRevision}];
  }
  function removalTargets(args) {
    if (args.items !== undefined && (args.path !== undefined || args.expectedRevision !== undefined || args.acceptedRevision !== undefined)) throw TypeError('Specify one deletion selection.');
    const items = args.items === undefined ? [{path: args.path, expectedRevision: args.expectedRevision, acceptedRevision:args.acceptedRevision}] : args.items;
    if (!Array.isArray(items) || !items.length || items.length > 1024) throw TypeError('Select between 1 and 1024 items.');
    const seen = new Set();
    return Object.freeze(items.map(item => {
      const selected = entry(item?.path);
      if (seen.has(selected.path)) throw TypeError('A deletion selection cannot contain duplicates.');
      seen.add(selected.path);
      if (!selected.directory && !/^[0-9a-f]{64}$/.test(item.expectedRevision || '')) throw TypeError('An exact selected file revision is required.');
      revisionOptions(item.acceptedRevision);
      return Object.freeze({path: selected.path, expectedRevision: selected.directory ? null : item.expectedRevision, acceptedRevision:selected.directory ? undefined : item.acceptedRevision});
    }));
  }
  async function refresh(destination = directory, mayApply) {
    if (destination !== '') path(destination);
    // An explicit reload of an empty view must confirm zero again. Keep
    // prior rows and never invalidate a listing on a background hint.
    if (!mayApply && !entries.length && destination === directory) hasListing = false;
    const listing = await files.list(destination); check();
    if (mayApply && !mayApply()) return {status: 'superseded'};
    if (!Array.isArray(listing.entries)) throw Error('Invalid account listing.');
    const next = listing.entries.map(item => ({...item, path: (destination ? destination + '/' : '') + item.name}));
    for (const item of next) path(item.path);
    directory = destination; entries = next; hasListing = true; emit();
    return {status: 'listed', directory};
  }
  async function confirmed(result, message) {
    notice = message;
    try { await refresh(); }
    catch (failure) {
      if (disposed) throw Object.assign(failure, {committed: true});
      error = message + ' Folder refresh failed: ' + failure.message;
    }
    return result;
  }
  async function relocate(action, source, destination, revision, acceptedRevision) {
    if (interrupted) throw Error('Check locations and dismiss the previous warning before moving another file.');
    try {
      await files.rename(source, destination, revision, ...revisionOptions(acceptedRevision));
    } catch (failure) {
      if (failure.outcome === 'unknown' && !failure.committed && !disposed) {
        interrupted = [source, destination];
        observations = null;
      }
      if (failure.status !== 409 || failure.outcome === 'unknown' || failure.committed) throw failure;
      const reason = action === 'move'
        ? 'File not moved. Select Refresh, check the latest file and choose an unused destination.'
        : 'File not renamed. Select Refresh, check the latest file and choose an unused name.';
      throw Object.assign(Error('Revision conflict. ' + reason, {cause: failure}), {status: 409});
    }
    check();
  }
  const ops = {
    async 'check-locations'() {
      const listings = new Map();
      for (const folder of new Set(interrupted.map(folderOf))) {
        const listing = await files.list(folder);
        check();
        if (!Array.isArray(listing.entries)) throw Error('Invalid account listing.');
        listings.set(folder, listing.entries.map(item => ({
          ...item, path:path((folder ? folder + '/' : '') + item.name)
        })));
      }
      // Matching names alone cannot prove which request wrote the file.
      observations = interrupted.map(value => ({
        path:value,
        present:listings.get(folderOf(value)).some(item => !item.directory && item.path === value)
      }));
      if (listings.has(directory)) {
        entries = listings.get(directory);
        hasListing = true;
      }
      return {outcome:'unknown', locations:structuredClone(observations)};
    },
    list: ({path: destination = directory}, review) =>
      refresh(destination, review?.signal && (() => !review.signal.aborted)),
    async snapshot({path: value}) {
      const selected = entry(value);
      if (selected.directory) return {...selected, sha256: null};
      const version = await files.version(selected.path); check(); return {...selected, ...version};
    },
    async open({path: value, openWith, expectedRevision, acceptedRevision}, review) {
      const context = review?.commandSignal ? {commandSignal:review.commandSignal, sha256:expectedRevision, acceptedRevision} : {};
      const active = () => {
        check();
        review?.signal.throwIfAborted();
      };
      const selected = entry(value);
      const pinned = openWith !== undefined || expectedRevision !== undefined || acceptedRevision !== undefined;
      if (pinned && (selected.directory || !/^[0-9a-f]{64}$/.test(expectedRevision || '') ||
          (openWith !== undefined && typeof openWith !== 'string'))) {
        throw TypeError('Choose one file and its exact revision.');
      }
      revisionOptions(acceptedRevision);
      const checkRevision = result => {
        if (pinned && (result.sha256 !== expectedRevision ||
            (acceptedRevision !== undefined && result.acceptedRevision !== acceptedRevision))) {
          throw Error('This file changed. Select it again before opening.');
        }
      };
      // A new audio copy may share a path with a previous open draft.
      // Read the exact accepted copy before resolving its Audio Editor.
      const exactCopy = review?.convertedCopy && pinned && acceptedRevision && /\.(wav|flac)$/i.test(value);
      if (openWith === undefined && !exactCopy) {
        if (selected.directory) return refresh(selected.path);
        if (pinned) {
          // A reviewed open must still refer to the confirmed revision before
          // activating a window. Activation leaves its unsaved edits alone.
          const current = await files.version(selected.path);
          active(); checkRevision(current);
        }
        const activated = await activateFile({...context, path: selected.path, name: selected.name, sessionId, sourceInstanceId: instanceId}); active();
        if (typeof activated !== 'boolean') throw TypeError('File activation must return a boolean.');
        if (activated) return {status: 'activated', path: selected.path};
      }
      const result = await files.read(selected.path); active(); checkRevision(result);
      const opened = await openFile({...context, path: selected.path, name: selected.name, sha256: result.sha256, ...(result.acceptedRevision && {acceptedRevision:result.acceptedRevision}), data: result.data, sessionId, sourceInstanceId: instanceId, ...(openWith === undefined ? {} : {openWith})}); active();
      if (opened?.status === 'activated') return {status: 'activated', path: selected.path};
      return {status: 'opened', path: selected.path, sha256: result.sha256};
    },
    async import({name, blob, path:source, expectedRevision, acceptedRevision}, review) {
      if (typeof name !== 'string' || name.includes('/')) throw TypeError('A filename is required.');
      const destination = path((directory ? directory + '/' : '') + name);
      // Immutable Blob capture and hashing are owned by Storage's real worker.
      if (review?.convertedCopy) {
        // Check the pinned source inside the authorized operation, immediately
        // before create-only storage. Never turn a collision into replacement.
        const selected = entry(source);
        const version = await files.version(source);
        check();
        review.signal.throwIfAborted();
        if (selected.directory || destination === source || !acceptedRevision ||
            version.acceptedRevision !== acceptedRevision || version.sha256 !== expectedRevision) {
          throw Error('The original changed. Refresh Files and select it again.');
        }
        const receipt = await files.write(destination, blob, null, {signal: review.signal});
        check();
        return confirmed({status:'saved',path:destination,sha256:receipt.sha256,
          acceptedRevision:receipt.acceptedRevision,bytes:receipt.bytes,committed:true},
          (files.temporary ? 'Saved in this tab: ' : 'Saved to your account: ') + name);
      }
      const result = await files.write(destination, blob); check();
      return confirmed({status: 'saved', path: destination, sha256: result.sha256, committed: true}, (files.temporary ? 'Saved in this tab: ' : 'Saved to your account: ') + name);
    },
    async mkdir({name}) {
      if (typeof name !== 'string' || name.includes('/')) throw TypeError('A folder name is required.');
      const destination = path((directory ? directory + '/' : '') + name);
      await files.mkdir(destination); check(); return confirmed({status: 'created', path: destination, committed: true}, files.temporary ? 'Folder created in this tab.' : 'Folder created on the server.');
    },
    async rename({path: value, name, expectedRevision, acceptedRevision}) {
      const selected = entry(value); if (selected.directory) throw Error('Folder moves are not enabled yet.');
      if (typeof name !== 'string' || name.includes('/')) throw TypeError('A filename is required.');
      if (!/^[0-9a-f]{64}$/.test(expectedRevision || '')) throw TypeError('An exact selected file revision is required.');
      const destination = path((directory ? directory + '/' : '') + name);
      await relocate('rename', selected.path, destination, expectedRevision, acceptedRevision); return confirmed({status: 'renamed', path: destination, committed: true}, files.temporary ? 'Renamed in this tab.' : 'Renamed on the server.');
    },
    async move({path: value, destination, expectedRevision, acceptedRevision}) {
      const selected = entry(value); if (selected.directory) throw Error('Folder moves are not enabled yet.');
      const target = path(destination);
      if (target === selected.path) throw Error('Choose a different destination.');
      if (!/^[0-9a-f]{64}$/.test(expectedRevision || '')) throw TypeError('An exact selected file revision is required.');
      await relocate('move', selected.path, target, expectedRevision, acceptedRevision);
      return confirmed({status: 'moved', path: target, committed: true}, files.temporary ? 'Moved in this tab.' : 'Moved on the server.');
    },
    async remove({items}) {
      const deletedPaths = [];
      try {
        for (const item of items) {
          check(); await files.remove(item.path, item.expectedRevision, ...revisionOptions(item.acceptedRevision));
          // Record the acknowledgement before a close/session check. Never
          // retry an interrupted mutation whose server outcome is unknown.
          deletedPaths.push(item.path); check();
        }
      } catch (failure) {
        const message = 'Confirmed deletion of ' + deletedPaths.length + ' of ' + items.length + ' items. Deletion stopped: ' + failure.message;
        if (!disposed) {
          try { await refresh(); } catch { /* The original mutation failure remains authoritative. */ }
        }
        throw Object.assign(Error(message), {cause: failure, outcome: failure.outcome, deletedPaths, deletedCount: deletedPaths.length, total: items.length});
      }
      return confirmed({status: 'deleted', committed: true, deletedPaths, deletedCount: deletedPaths.length, total: items.length},
        files.temporary ? 'Deleted from this tab.' : items.length === 1 ? 'Deleted from your account.' : 'Deleted ' + deletedPaths.length + ' items from your account.');
    },
    async 'cancel-delete'({path: value, expectedRevision}) {
      const mirror = await openConflictMirror();
      check();
      const {entries: conflicts} = await mirror.list('/' + directory);
      check();
      const selected = conflicts.find(item => item.path === '/' + value && item.version === expectedRevision
        && item.deleted && item.status === 'conflict');
      if (!selected) throw Error('The pending deletion changed. Select it again.');
      if (selected.directory) {
        await mirror.cancelFolderDeletion(selected.path, expectedRevision);
      } else {
        await mirror.resolve(selected.path, 'server', expectedRevision);
      }
      check();
      return confirmed({status: 'resolved', path: value}, 'Cancelled the pending deletion on this device.');
    },
    async 'keep-folder'({path: value, destination, expectedRevision}) {
      const mirror = await openConflictMirror();
      check();
      const source = '/' + value;
      const tree = await mirror.conflictTree(source, expectedRevision);
      const items = tree.filter(item => !item.deleted);
      const targets = items.map(item => path(destination + item.path.slice(source.length)));
      const copy = {status: 'copied', path: destination, committed: true};
      let saved = 0;
      try {
        for (const [index, item] of items.entries()) {
          check();
          const target = targets[index];
          if (item.directory) {
            await files.mkdir(target);
          } else {
            const snapshot = await mirror.acquireSnapshot(item.path, {expected: item.version, signal});
            try {
              check();
              if (snapshot.sha256 !== item.sha256) throw Error('A device file changed while copying.');
              const receipt = await files.write(target, snapshot.data.slice(), null, {signal});
              if (!confirmsSnapshot(receipt, snapshot)) throw Error('The saved file could not be verified.');
            } finally {
              snapshot.release();
            }
          }
          saved++;
        }
        check();
        await mirror.resolveConflictTree(source, '/' + destination, expectedRevision, tree);
        check();
      } catch (failure) {
        if (!saved || disposed) throw failure;
        return confirmed(copy, 'Copied ' + saved + ' of ' + items.length + ' items to ' + destination +
          '. The original conflict remains open. ' + failure.message);
      }
      return confirmed({...copy, status: 'resolved'}, 'Saved the device folder to ' + destination + ' and cleared the sync conflict.');
    },
    async 'keep-both'({path: value, destination, expectedRevision}) {
      const mirror = await openConflictMirror();
      check();
      // Keep the device revision until Files confirms its exact upload.
      const snapshot = await mirror.acquireSnapshot('/' + value, {expected: expectedRevision, signal});
      try {
        check();
        if (snapshot.status !== 'conflict') throw Error('The file conflict changed. Select it again.');
        let receipt;
        try {
          receipt = await files.write(destination, snapshot.data.slice(), null, {signal});
        } catch (failure) {
          if (failure.status !== 409 && failure.outcome !== 'unknown') throw failure;
          // A retry can reuse an already-saved copy with identical contents.
          const existing = await files.version(destination).catch(() => null);
          if (existing?.sha256 !== snapshot.sha256) {
            if (failure.status === 409) throw Error('That filename already exists. Choose a different name.');
            throw failure;
          }
          receipt = existing;
        }
        check();
        if (!confirmsSnapshot(receipt, snapshot)) throw Error('The saved copy could not be verified. Refresh Files before trying again.');
        const result = {status: 'copied', path: destination, sha256: receipt.sha256, committed: true};
        try {
          // Resolve only the selected local revision, even if another tab edited
          // the original while the separate account copy was being uploaded.
          await mirror.resolve('/' + value, 'server', expectedRevision);
          check();
        } catch (failure) {
          if (disposed) throw Object.assign(failure, {committed: true});
          return confirmed(result, 'Saved a copy to ' + destination + '. The original still needs attention: ' + failure.message);
        }
        return confirmed({...result, status: 'resolved'}, 'Saved the device copy to ' + destination + ' and cleared the sync conflict.');
      } finally {
        snapshot.release();
      }
    },
    async download({path: value, expectedRevision, acceptedRevision}) {
      const selected = entry(value); if (selected.directory) throw Error('Choose a file.');
      const result = await files.read(selected.path); check();
      if (result.sha256 !== expectedRevision || (acceptedRevision !== undefined && result.acceptedRevision !== acceptedRevision)) throw Error('This file changed. Select it again before downloading.');
      return {name: selected.name, data: result.data, sha256: result.sha256};
    }
  };
  return Object.freeze({inspect,
    dismissRecovery() {
      check();
      if (busy) throw Error('Wait for Files to finish.');
      interrupted = observations = null;
      if (error.includes('Check locations')) error = '';
      emit();
    },
    subscribe(listener) { check(); listeners.add(listener); return () => listeners.delete(listener); },
    async execute(request, authority, review) {
      review?.signal.throwIfAborted();
      check();
      if (!request || request.instanceId !== instanceId || request.sessionId !== sessionId || !Object.hasOwn(ops, request.operation)) throw Error('Explicit current Files instance and session target required.');
      // Bytes are explicit operation input, never returned by ordinary inspect.
      const operation = request.operation, args = {...request.args}, capturedDirectory = directory;
      // Capture and validate the entire selection before any asynchronous
      // authorization. A caller cannot substitute targets during that wait.
      if (operation === 'remove') args.items = removalTargets(args);
      if (operation === 'import' && args.expectedDirectory !== undefined && args.expectedDirectory !== capturedDirectory) throw Error('The destination folder changed. Choose Upload again in the destination folder.');
      let destination = null;
      if (operation === 'move') destination = path(args.destination);
      if (['keep-both', 'keep-folder', 'cancel-delete'].includes(operation)) {
        if (typeof openConflictMirror !== 'function') throw Error('Account file conflicts are unavailable.');
        const source = path(args.path);
        if (source.slice(0, Math.max(0, source.lastIndexOf('/'))) !== capturedDirectory) throw Error('Reopen the folder with the file conflict.');
        if (typeof args.expectedRevision !== 'string' || !args.expectedRevision || args.expectedRevision.length > 128) throw TypeError('Select an exact conflict revision.');
      }
      if (operation === 'keep-both' || operation === 'keep-folder') {
        if (typeof args.name !== 'string' || args.name.includes('/')) throw TypeError('Enter a name for the device copy.');
        destination = path((capturedDirectory ? capturedDirectory + '/' : '') + args.name);
        if (destination === args.path) throw Error('Choose a new name for the device copy.');
        args.destination = destination;
      }
      if (['import', 'mkdir', 'rename'].includes(operation)) {
        if (typeof args.name !== 'string' || args.name.includes('/')) throw TypeError('A file or folder name is required.');
        destination = path((capturedDirectory ? capturedDirectory + '/' : '') + args.name);
      }
      // A mirror hint requests only the visible folder. It must never lock the
      // browser, change folders, erase an error, or replace a newer response.
      const background = operation === 'list' && args.ifIdle === true;
      const capturedRevision = revision;
      if (background && args.path !== undefined) throw Error('Only the current folder can be refreshed in the background.');
      const checking = operation === 'check-locations';
      const capturedMove = interrupted;
      if (checking) {
        if (!capturedMove || Object.keys(args).length) throw Error('Choose an interrupted move in this window.');
        observations = null;
        emit();
      }
      const targets = checking ? [...new Set(capturedMove.map(folderOf))].map(path => ({path, expectedRevision:null}))
        : operation === 'remove' ? args.items : [{path: args.path ?? capturedDirectory, expectedRevision: args.expectedRevision ?? null, acceptedRevision:args.acceptedRevision}];
      // Every selected resource must be authorized before the first write.
      for (const target of targets) {
        if (await authorize(authority, Object.freeze({instanceId, sessionId, operation:checking ? 'list' : operation,
          directory: capturedDirectory, path: target.path, destination,
          expectedRevision: target.expectedRevision, ...(target.acceptedRevision !== undefined && {acceptedRevision:target.acceptedRevision})})) !== true) throw Error('Files operation denied.');
        check();
      }
      check();
      if (background) {
        const current = () => !busy && !disposed && revision === capturedRevision && directory === capturedDirectory;
        if (!current()) return {status: 'superseded'};
        try { return await refresh(capturedDirectory, current); }
        catch (failure) {
          if (!current()) return {status: 'superseded'};
          throw failure;
        }
      }
      // Folder-relative writes must not drift to a different resource while
      // an asynchronous permission decision is pending.
      if (checking && capturedMove !== interrupted) throw Error('The pending move changed.');
      review?.signal.throwIfAborted();
      if (review && review.revision !== revision) throw Error('Files changed. Inspect the folder again.');
      if (directory !== capturedDirectory) throw Error('Files folder changed while authorization was pending.');
      if (busy) throw Error('A Files operation is already running.'); busy = true; error = ''; notice = ''; emit();
      try { return await ops[operation](args, review); }
      catch (failure) { if (!disposed) { error = failure.message; if (failure.outcome === 'unknown') error += interrupted && ['move','rename'].includes(operation)
        ? ' Check the server using Check locations before trying again.' : ' Check the server before retrying.'; } throw failure; }
      finally { busy = false; if (!disposed) emit(); }
    },
    dispose() { if (disposed) return; disposed = true; interrupted = observations = null; entries = []; listeners.clear(); }
  });
}

// Mirror notifications are hints. Only an authorized server listing supplies rows.
// Track versions once per visible folder, including files we already see. A stale
// mirror must not trigger repeated listings after a server rename or deletion.
export function watchSyncedFiles() {
  let folder;
  let seen = new Map();
  return (view, snapshot, claimed) => {
    if (view.busy || view.disposed || !snapshot || view.directory !== snapshot.directory) return false;
    if (view.directory !== folder) {
      folder = view.directory;
      seen.clear();
    }
    const listed = new Set(view.entries.map(item => item.name));
    const next = new Map();
    let refresh = false;
    for (const item of snapshot.entries) {
      if (item.directory || item.deleted || item.status !== 'synced') continue;
      next.set(item.name, item.version);
      if (!listed.has(item.name) && (!seen.has(item.name) || seen.get(item.name) !== item.version)) {
        refresh = true;
        claimed?.set(item.name, item.version);
      }
    }
    seen = next;
    return refresh;
  };
}

// A foreground operation can supersede a background read. Keep only the
// interrupted claims, never an operation or arguments supplied by a caller.
// Each new synced version receives at most one extra idle listing.
export function createSyncedListingRefresh(execute, recheck) {
  const needsList = watchSyncedFiles();
  let interrupted, running = false, missed = false;
  return async (view, snapshot) => {
    if (view.busy || view.disposed || !snapshot || view.directory !== snapshot.directory) return;
    if (running) { missed = true; return; }

    const fresh = new Map();
    const requested = needsList(view, snapshot, fresh);
    const listed = interrupted && new Set(view.entries.map(entry => entry.name));
    const retry = interrupted?.directory === view.directory && snapshot.entries.some(item =>
      !item.directory && !item.deleted && item.status === 'synced' &&
      interrupted.claims.has(item.name) && interrupted.claims.get(item.name) === item.version &&
      !listed.has(item.name));
    interrupted = undefined;
    if (!requested && !retry) return;

    running = true;
    try {
      const result = await execute('list', {ifIdle: true});
      if (result.status === 'superseded' && fresh.size) {
        interrupted = {directory: view.directory, claims: fresh};
      }
    } finally {
      running = false;
      // The foreground task may already have finished and React may never
      // observe a busy state. Re-evaluate the latest folder after the debounce.
      const again = missed || interrupted;
      missed = false;
      if (again) recheck();
    }
  };
}

// Direct server saves (for example, a PDF saved under another name) do not
// pass through the offline mirror. A notification can only invalidate the
// current list. Never trust it to supply a row, revision or file contents.
export function createAccountFolderRefresh(controller, execute, signal) {
  let queued = null, running = false, timer = null;
  function schedule() {
    if (!queued || running || timer !== null || signal.aborted) return;
    const view = controller.inspect();
    if (view.disposed || queued.directory !== view.directory) { queued = null; return; }
    if (view.busy) return;
    timer = setTimeout(async () => {
      timer = null;
      const current = controller.inspect();
      if (!queued || current.disposed || signal.aborted) return;
      if (queued.directory !== current.directory) { queued = null; return; }
      if (current.busy) return;
      const request = queued;
      queued = null;
      running = true;
      try {
        const result = await execute('list', {ifIdle:true});
        if (result?.status === 'superseded' && !queued && !request.retried) {
          queued = {directory:request.directory, retried:true};
        }
      } catch {
        // A failed read leaves the last confirmed rows intact. A user may
        // still choose Refresh. Never retry a denied request automatically.
      } finally {
        running = false;
        schedule();
      }
    }, 80);
  }
  const unsubscribe = controller.subscribe(schedule);
  signal.addEventListener('abort', () => {
    unsubscribe();
    clearTimeout(timer);
    queued = null;
  }, {once:true});
  return directory => {
    if (signal.aborted || controller.inspect().directory !== directory) return;
    queued = {directory, retried:false};
    schedule();
  };
}
