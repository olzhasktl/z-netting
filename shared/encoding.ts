// Byte and text helpers shared by browser and Node (both expose globalThis.crypto).

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });

export const utf8 = (text: string): Uint8Array => encoder.encode(text);
export const fromUtf8 = (bytes: Uint8Array): string => decoder.decode(bytes);

export function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

export function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function fromBase64Url(text: string): Uint8Array {
  if (!/^[A-Za-z0-9_-]*$/.test(text)) throw new Error('BAD_BASE64URL');
  const padded = text.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((text.length + 3) % 4);
  const binary = atob(padded);
  return Uint8Array.from(binary, (c) => c.charCodeAt(0));
}

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes as BufferSource);
  return toHex(new Uint8Array(digest));
}

// Canonical form: nested arrays of strings only, serialized by JSON.stringify with no
// whitespace. Restricting the shape is what makes the serialization unambiguous.
export type Canonical = string | Canonical[];

export function canonicalBytes(value: Canonical): Uint8Array {
  const check = (v: Canonical): void => {
    if (typeof v === 'string') return;
    if (!Array.isArray(v)) throw new Error('NON_CANONICAL');
    v.forEach(check);
  };
  check(value);
  return utf8(JSON.stringify(value));
}

export const isHex64 = (s: unknown): s is string => typeof s === 'string' && /^[0-9a-f]{64}$/.test(s);
export const isHex32 = (s: unknown): s is string => typeof s === 'string' && /^[0-9a-f]{32}$/.test(s);
