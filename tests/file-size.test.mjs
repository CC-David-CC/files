import assert from 'node:assert/strict';
import test from 'node:test';
import {formatExactFileSize, formatFileSize} from '../src/file-size.mjs';
import {listingDisplay} from '../src/listing-state.mjs';

const english = {formatNumber: (value, options) => new Intl.NumberFormat('en-US', options).format(value)};

test('sizes below a kilobyte show exact bytes and use singular and plural units', () => {
  assert.equal(formatFileSize(english, {size: 0}), '0 bytes');
  assert.equal(formatFileSize(english, {size: 1}), '1 byte');
  assert.equal(formatFileSize(english, {size: 3}), '3 bytes');
  assert.equal(formatFileSize(english, {size: 999}), '999 bytes');
});

test('larger rows use SI units and selected files keep the exact byte count', () => {
  assert.equal(formatFileSize(english, {size: 1000}), '1 kB');
  assert.equal(formatFileSize(english, {size: 1500}), '1.5 kB');
  assert.equal(formatFileSize(english, {size: 999950}), '1 MB');
  assert.equal(formatFileSize(english, {size: 128 * 1024 ** 2}), '134.2 MB');
  assert.equal(formatExactFileSize({size: 1500}),
    new Intl.NumberFormat(undefined, {style: 'unit', unit: 'byte', unitDisplay: 'long'}).format(1500));
});

test('directories and unavailable sizes remain distinct from empty files', () => {
  for (const file of [null, false, {}, {isDir: true, size: 0}, {size: -1}, {size: null}, {size: NaN}, {size: 1.2}]) {
    assert.equal(formatFileSize(english, file), null);
    assert.equal(formatExactFileSize(file), null);
  }
});

test('every listing display keeps its file-size formatter', () => {
  for (const state of [
    {entries: [], hasListing: false, busy: false},
    {entries: [], hasListing: true, busy: false},
    {entries: [], hasListing: true, busy: true},
    {entries: [{path: 'total.txt', bytes: 3}], hasListing: true, busy: false},
  ]) {
    assert.equal(listingDisplay(state, false, false).i18n.formatters.formatFileSize, formatFileSize);
  }
});
