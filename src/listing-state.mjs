import {formatFileSize} from './file-size.mjs';

const formatters = {formatFileSize};

// Chonky owns the filter and only shows its empty view when no rows match.
// The toolbar accepts null for an unknown count, and undefined for its usual
// count of visible rows. Neither a pending read nor a failed read proves zero.
function display(empty, count, loading) {
  const messages = {'chonky.fileList.nothingToShow': empty};
  if (count) messages['chonky.toolbar.unknownFileCount'] = count;
  return {i18n:{messages, formatters}, totalFileCount:count ? null : undefined, loading};
}
const initial = display('Loading files…', 'Loading…', 'initial');
const failed = display('Could not load files. Choose Refresh.', 'Unavailable');
const working = display('Working…', 'Working…');
const empty = display('This folder is empty.');
const filtered = display('No matches. Clear the filter.');

export function listingDisplay(state, opening, pending) {
  if (state.entries.length) return filtered;
  if (!state.hasListing && opening) return initial;
  if (state.busy || pending) return working;
  return state.hasListing ? empty : failed;
}

// A double-click belongs to one rendered listing. Keep only its revision,
// never a path or callback that could open an item after a refresh.
export function rowGesture(rendered, current, pending, detail, firstRevision) {
  const blocked = pending || rendered.busy || current.busy || current.disposed ||
    rendered.revision !== current.revision ||
    (detail === 2 && firstRevision !== current.revision);
  return {blocked, firstRevision: !blocked && detail === 1 ? current.revision : null};
}

export function retryOpenStatus(busy) {
  return busy ? 'Files is busy. Nothing opened.' : 'Ready. Try opening the item again.';
}
