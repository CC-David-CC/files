// Account inventory contains only paths and entry kinds. Keep it local. Only
// fetch revision metadata for the small page the user is about to choose from.
export const pageSize = 6;
const unsafe = /[\\\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069]/u;
const fold = value => value.normalize('NFC').toLowerCase();
const changed = () => { throw Error('Search results changed.'); };

function matching(entries, query) {
  const paths = new Set(), matches = [];
  for (const entry of entries) {
    const path = entry?.path;
    if (typeof path !== 'string' || typeof entry.directory !== 'boolean' || paths.has(path)) changed();
    paths.add(path);
    if (entry.directory) continue;
    const parts = path.split('/');
    if (path.length > 2048 || unsafe.test(path) ||
        parts.some(part => !part || part.startsWith('.') || part !== part.trim())) continue;
    const name = parts.pop();
    if (fold(name).includes(query)) matches.push({name, path, folder:parts.join('/')});
  }
  return matches.sort((a,b) => a.name.localeCompare(b.name) || a.folder.localeCompare(b.folder));
}

function sameVersion(a, b) {
  return a?.sha256 === b.sha256 && a?.acceptedRevision === b.acceptedRevision;
}

export function createFileSearch({files, instanceId, sessionId, authority, authorize, controller, execute, signal}) {
  if (files.temporary) return;
  return async function search({name, local, start=0}, request) {
    const query = fold(name.trim());
    if (!query || !Number.isSafeInteger(start) || start < 0 || start % pageSize) changed();
    const view = controller.inspect();
    function check() {
      signal.throwIfAborted();
      request.throwIfAborted();
      files.check();
      const now = controller.inspect();
      if (now.busy || now.disposed || !now.hasListing || now.revision !== view.revision ||
          now.directory !== view.directory) changed();
    }
    async function allowed(operation, path) {
      check();
      const ok = await authorize(authority, Object.freeze({instanceId,sessionId,operation,
        directory:view.directory,path,destination:null}));
      if (ok !== true) changed();
      check();
    }
    async function version(path) {
      await allowed('snapshot', path);
      const value = await files.version(path);
      check();
      if (!/^[a-f0-9]{64}$/.test(value?.sha256) ||
          !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\.[1-9][0-9]{0,18}$/.test(value?.acceptedRevision)) changed();
      return {sha256:value.sha256, acceptedRevision:value.acceptedRevision};
    }
    let entries;
    if (local) {
      await allowed('list', view.directory);
      entries = view.entries;
    } else {
      await allowed('inventory', '');
      const result = await files.inventory();
      check();
      if (result?.complete === false) return {limited:true};
      if (result?.complete !== true || !Array.isArray(result.entries) || result.entries.length > 2048) changed();
      entries = result.entries;
    }
    const rows = matching(entries, query);
    const choices = [];
    for (const row of rows.slice(start, start + pageSize)) {
      const pinned = await version(row.path);
      choices.push({...row, async select() {
        if (!sameVersion(await version(row.path), pinned)) changed();
        const listed = await execute('list', {path:row.folder}, {signal:request, revision:view.revision});
        request.throwIfAborted();
        signal.throwIfAborted();
        files.check();
        const next = controller.inspect();
        if (listed.status !== 'listed' || next.disposed || next.busy || next.directory !== row.folder ||
            next.entries.filter(item => !item.directory && item.path === row.path).length !== 1) changed();
        return {path:row.path, expectedRevision:pinned.sha256, acceptedRevision:pinned.acceptedRevision};
      }});
    }
    return {choices, start, total:rows.length, revision:view.revision};
  };
}
