// 浏览器与 Node 22 共用的编码和随机数接口。
export const utf8 = {
  encode: (s: string) => new TextEncoder().encode(s),
  decode: (bytes: Uint8Array) => new TextDecoder('utf-8', { fatal: true }).decode(bytes),
};
export function concatBytes(a: Uint8Array, b: Uint8Array) {
  const out = new Uint8Array(a.length + b.length);
  out.set(a);
  out.set(b, a.length);
  return out;
}
// 只用于固定长度的短密钥，不把大附件转成字符串。
export function bytesToBase64(bytes: Uint8Array) {
  return btoa(String.fromCharCode(...bytes));
}
export function base64ToBytes(text: string) {
  return Uint8Array.from(atob(text), (ch) => ch.charCodeAt(0));
}
export function randomBytes(length: number) {
  return crypto.getRandomValues(new Uint8Array(length));
}
