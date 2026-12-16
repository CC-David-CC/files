// A listing revision identifies a view, not the rows a filtered search disclosed.
// Keep only the most recent page. Desktop separately binds it to the chat turn.
const unsafe = /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069]/u;
export function reviewedFiles() {
  let page;
  function inspect({directory, entries, revision, hasListing}, args) {
    page = undefined;
    if (!args || typeof args !== 'object' || Array.isArray(args) || Object.keys(args).some(k => k !== 'query') ||
        (args.query !== undefined && (typeof args.query !== 'string' || args.query.length > 120 || unsafe.test(args.query)))) {
      throw TypeError('Use a name filter only.');
    }
    if (!hasListing || unsafe.test(directory)) throw Error('Folder contents are unavailable. Choose Refresh.');
    const query = (args.query ?? '').trim().toLowerCase();
    const rows = [];
    let total = 0, length = 0;
    for (const row of entries) {
      if (unsafe.test(row.path) || row.name.includes('/') || !row.name.toLowerCase().includes(query)) continue;
      total++;
      if (rows.length >= 50 || length >= 56000) continue;
      const item = {name:row.name, path:row.path, directory:Boolean(row.directory)};
      length += JSON.stringify(item).length;
      if (length <= 56000) rows.push(item);
    }
    page = {directory, revision, paths:new Set(rows.filter(row => !row.directory).map(row => row.path))};
    return {directory, revision, total, entries:rows};
  }
  function validate(state, args, textOnly = false) {
    if (!args || Array.isArray(args) || typeof args.path !== 'string' || !Number.isSafeInteger(args.revision) ||
        Object.keys(args).some(k => !['path', 'revision'].includes(k))) throw TypeError('Supply a file path and the inspected revision.');
    if (!page || page.directory !== state.directory || page.revision !== state.revision ||
        args.revision !== page.revision || !page.paths.has(args.path) || !state.hasListing ||
        !state.entries.some(e => !e.directory && e.path === args.path)) {
      throw Error('Inspect the current folder and choose a file returned by that search.');
    }
    if (textOnly && !/\.txt$/i.test(args.path)) throw Error('Choose a plain .txt file for this chat.');
  }
  return {inspect,validate};
}
