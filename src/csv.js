// Minimal RFC 4180 CSV reader/writer (no dependencies).
const NEEDS_QUOTES = /[",\r\n]|^\s|\s$/;

function field(value) {
  const s = value == null ? '' : String(value);
  return NEEDS_QUOTES.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** rows: array of arrays. Output starts with a UTF-8 BOM so Excel reads accents correctly. */
export function stringifyCsv(rows) {
  return '﻿' + rows.map((r) => r.map(field).join(',')).join('\r\n') + '\r\n';
}

/** Returns an array of rows (arrays of strings). Blank lines are skipped. */
export function parseCsv(text) {
  const src = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const rows = [];
  let row = [];
  let cur = '';
  let inQuotes = false;
  let touched = false; // anything seen in the current row (so "" counts)

  const endField = () => {
    row.push(cur);
    cur = '';
  };
  const endRow = () => {
    endField();
    if (touched || row.length > 1 || row[0] !== '') rows.push(row);
    row = [];
    touched = false;
  };

  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (inQuotes) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          cur += '"';
          i++;
        } else inQuotes = false;
      } else cur += ch;
      continue;
    }
    if (ch === '"') {
      inQuotes = true;
      touched = true;
    } else if (ch === ',') {
      endField();
      touched = true;
    } else if (ch === '\r') {
      if (src[i + 1] === '\n') i++;
      endRow();
    } else if (ch === '\n') {
      endRow();
    } else cur += ch;
  }
  if (inQuotes) throw new Error('The CSV has a quoted value that is never closed (a missing " character).');
  if (cur !== '' || row.length > 0 || touched) endRow();
  return rows;
}
