// Room secrets never go into Firestore or a URL. The six digits only locate an invitation.
const encoder = new TextEncoder();
const curve = { name: 'ECDH', namedCurve: 'P-256' };
export const encode = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes)));
export const decode = text => Uint8Array.from(atob(text), c => c.charCodeAt(0));

export async function keyPair() {
  const pair = await crypto.subtle.generateKey(curve, true, ['deriveBits']);
  return {
    privateKey: await crypto.subtle.exportKey('jwk', pair.privateKey),
    publicKey: encode(await crypto.subtle.exportKey('raw', pair.publicKey))
  };
}

export function contentKey(raw) {
  return crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
}

export async function pairDevices(privateKey, peer, sessionId) {
  const local = await crypto.subtle.importKey('jwk', privateKey, curve, false, ['deriveBits']);
  const remote = await crypto.subtle.importKey('raw', decode(peer), curve, false, []);
  const shared = await crypto.subtle.deriveBits({ name: 'ECDH', public: remote }, local, 256);
  const root = await crypto.subtle.importKey('raw', shared, 'HKDF', false, ['deriveBits']);
  const derive = info => crypto.subtle.deriveBits({
    name: 'HKDF', hash: 'SHA-256', salt: encoder.encode(sessionId), info: encoder.encode(info)
  }, root, 256);
  const key = await contentKey(await derive('LoopFlow pairing v1'));
  const check = new DataView(await derive('LoopFlow verification v1')).getUint32(0);
  const digits = String(check % 100000000).padStart(8, '0');
  return { key, verification: digits.slice(0, 4) + ' ' + digits.slice(4) };
}

export async function seal(key, context, bytes) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const algorithm = { name: 'AES-GCM', iv, additionalData: encoder.encode(context) };
  const ciphertext = await crypto.subtle.encrypt(algorithm, key, bytes);
  const output = new Uint8Array(12 + ciphertext.byteLength);
  output.set(iv);
  output.set(new Uint8Array(ciphertext), 12);
  return output;
}

export async function unseal(key, context, bytes) {
  const algorithm = { name: 'AES-GCM', iv: bytes.slice(0, 12), additionalData: encoder.encode(context) };
  return new Uint8Array(await crypto.subtle.decrypt(algorithm, key, bytes.slice(12)));
}
