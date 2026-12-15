const units = ['byte', 'kilobyte', 'megabyte', 'gigabyte', 'terabyte', 'petabyte'];
const byteOptions = {style: 'unit', unit: 'byte', unitDisplay: 'long'};
const exactBytes = new Intl.NumberFormat(undefined, byteOptions);

function hasSize(file) {
  return !file?.isDir && Number.isSafeInteger(file?.size) && file.size >= 0;
}

export function formatFileSize(intl, file) {
  if (!hasSize(file)) return null;
  if (file.size < 1000) return intl.formatNumber(file.size, byteOptions);

  let amount = file.size / 1000, unit = 1;
  // Promote values that would round to 1,000 of the smaller unit.
  while (amount >= 999.95 && unit < units.length - 1) {
    amount /= 1000;
    unit += 1;
  }
  return intl.formatNumber(amount, {
    style: 'unit', unit: units[unit], unitDisplay: 'short', maximumFractionDigits: 1,
  });
}

export function formatExactFileSize(file) {
  return hasSize(file) ? exactBytes.format(file.size) : null;
}
