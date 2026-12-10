/** Local-time stamp used in folder and file names: YYYY-MM-DD-HHmmss */
export function formatStamp(date = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return (
    `${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())}` +
    `-${p(date.getHours())}${p(date.getMinutes())}${p(date.getSeconds())}`
  );
}

export const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function chunk(list, size) {
  const out = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

/** Remove secret strings from text before it is shown or thrown. */
export function redact(text, secrets = []) {
  let out = String(text);
  for (const s of secrets) {
    if (s && String(s).length >= 4) out = out.split(String(s)).join('***');
  }
  return out;
}

export function sameShop(a, b) {
  return String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();
}
