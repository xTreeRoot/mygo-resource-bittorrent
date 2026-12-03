// 校验和标准化公开磁力链接；不发起网络请求。
const base32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function fromBase32(value) {
  let bits = 0, buffer = 0, hex = '';
  for (const character of value.toUpperCase()) {
    buffer = (buffer << 5) | base32.indexOf(character);
    bits += 5;
    if (bits >= 8) { bits -= 8; hex += ((buffer >>> bits) & 255).toString(16).padStart(2, '0'); }
  }
  return hex;
}

export function parseMagnet(value) {
  if (typeof value !== 'string' || value.length > 65536 || !value.startsWith('magnet:?')) return null;
  let id, name;
  try {
    for (const part of value.slice(8).split('&')) {
      const at = part.indexOf('=');
      if (at < 0) continue;
      const key = part.slice(0, at), text = decodeURIComponent(part.slice(at + 1).replace(/\+/g, ' '));
      if (key === 'dn') name = text;
      if (key !== 'xt') continue;
      const v1 = /^urn:btih:([a-fA-F0-9]{40}|[A-Za-z2-7]{32})$/.exec(text);
      const v2 = /^urn:btmh:1220([a-fA-F0-9]{64})$/.exec(text);
      if (v1) id = v1[1].length === 32 ? fromBase32(v1[1]) : v1[1].toLowerCase();
      if (v2 && !id) id = v2[1].toLowerCase();
    }
  } catch { return null; }
  return id ? { id, magnet: value, name: name || "正在解析磁力信息…", namePending: !name } : null;
}

export function makeMagnet(hash, name) {
  if (!/^[a-fA-F0-9]{40}$/.test(hash)) return null;
  return `magnet:?xt=urn:btih:${hash.toLowerCase()}&dn=${encodeURIComponent(name)}&tr=${encodeURIComponent('udp://tracker.opentrackr.org:1337/announce')}`;
}

export function sizeText(value) {
  if (!Number.isSafeInteger(value) || value < 0) return '大小待解析';
  if (value >= 1073741824) return `${(value / 1073741824).toFixed(2)} GB`;
  if (value >= 1048576) return `${(value / 1048576).toFixed(1)} MB`;
  if (value >= 1024) return `${(value / 1024).toFixed(1)} KB`;
  return `${value} B`;
}
