import React, {useEffect, useId, useRef, useState} from 'react';
import {pageSize} from './search.mjs';

const h = React.createElement;
export function SearchFiles({search, state, pending, reveal}) {
  const dialog = useRef(null), trigger = useRef(null), input = useRef(null), job = useRef(null);
  const [name, setName] = useState(''), [local, setLocal] = useState(false);
  const [page, setPage] = useState(null), [status, setStatus] = useState('');
  const heading = useId();
  const restoreFocus = useRef(false);
  function returnFocus() {
    if (!restoreFocus.current || trigger.current.disabled) return;
    restoreFocus.current = false;
    if (document.activeElement === document.body) trigger.current.focus({preventScroll:true});
  }
  // A cancelled folder read can leave the original trigger disabled until
  // the request settles. Never take focus back from another control.
  useEffect(returnFocus, [state.busy, state.hasListing, pending]);
  function clear() {
    job.current?.abort();
    job.current = null;
    setPage(null);
    setStatus('');
  }
  function close() {
    clear();
    setName('');
    setLocal(false);
    restoreFocus.current = true;
    dialog.current.close();
    returnFocus();
  }
  useEffect(() => () => job.current?.abort(), []);
  const stale = page && page.revision !== state.revision;
  async function run(start = 0) {
    clear();
    const current = job.current = new AbortController();
    setStatus('Searching…');
    try {
      const result = await search({name,local,start},current.signal);
      if (current.signal.aborted) return;
      if (result.limited) {
        setStatus('Too many folders or files to search all locations. Try This folder only.');
      } else if (!result.choices.length) {
        setStatus(start ? 'The file list changed. Search again.' :
          local ? 'No matching files in this folder.' : 'No matching files in any folder.');
      } else {
        setPage(result);
        const range = result.total > pageSize ? (start+1)+'–'+(start+result.choices.length)+' of ' : '';
        setStatus(range+result.total+(result.total===1 ? ' file.' : ' files.')+
          ' Choose a location to select the file. Use Open when ready.');
      }
    } catch {
      if (!current.signal.aborted) setStatus(local ? 'Could not check this folder. Refresh and try again.' :
        'Search is unavailable. Try again or use This folder only.');
    }
  }
  async function choose(choice) {
    const current = job.current;
    if (!current || stale || state.busy) return;
    setPage(null);
    setStatus('Checking file…');
    try {
      const selected = await choice.select();
      if (current.signal.aborted) return;
      close();
      reveal(selected, trigger.current);
    } catch {
      if (!current.signal.aborted) setStatus('The file or folder could not be verified. Search again.');
    }
  }
  return h(React.Fragment, null,
    h('button', {ref:trigger, type:'button', disabled:state.busy || pending || !state.hasListing,
      onClick:() => { restoreFocus.current = false; dialog.current.showModal(); input.current.focus(); }}, 'Search files'),
    h('dialog', {className:'webos-files-dialog webos-files-search', ref:dialog, 'aria-labelledby':heading,
      onKeyDown:e=>{if (e.key === 'Escape' && !e.nativeEvent.isComposing) { e.preventDefault(); e.stopPropagation(); close(); }},
      onCancel:e=>{ e.preventDefault(); close(); }},
      h('header', null, h('h2', {id:heading}, 'Search files'), h('button', {type:'button',onClick:close}, 'Close')),
      h('form', {onSubmit:e=>{e.preventDefault(); if (name.trim() && !state.busy) void run();}},
        h('input', {ref:input, type:'search', value:name, placeholder:'Filename or part of it', maxLength:255,
          'aria-label':'Filename', autoComplete:'off', onChange:e=>{clear(); setName(e.target.value);}}),
        h('button', {type:'submit', disabled:!name.trim() || state.busy}, 'Search')),
      h('label', null, h('input', {type:'checkbox', checked:local,
        onChange:e=>{clear();setLocal(e.target.checked);}}), 'This folder only'),
      h('div', {className:'search-folder'}, local ? 'My files' + (state.directory ? ' / '+state.directory : '') : 'All folders in My files'),
      h('p', {role:'status'}, stale ? 'The folder changed. Search again.' : status),
      page && !stale && h('ul', null, page.choices.map(choice =>
        h('li', {key:choice.path}, h('button', {type:'button', onClick:()=>void choose(choice)},
          h('bdi', null, choice.name),
          h('bdi', {className:'search-folder'}, 'My files' + (choice.folder ? ' / '+choice.folder : '')))))),
      page && !stale && page.total > pageSize && h('footer', null,
        h('button', {type:'button',disabled:page.start===0,onClick:()=>void run(page.start-pageSize)}, 'Previous'),
        h('button', {type:'button',disabled:page.start+pageSize>=page.total,onClick:()=>void run(page.start+pageSize)}, 'Next'))));
}
