// 32 symbols, omitting 0/O and 1/I. Five random bits select each symbol.
const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export function makeRoomCode() {
  const bytes = new Uint8Array(6);
  let code;
  do {
    crypto.getRandomValues(bytes);
    code = Array.from(bytes, byte => alphabet[byte & 31]).join('');
  } while (!validRoomCode(code));
  return code;
}

export function normalizeRoomCode(value) {
  return String(value ?? '').replace(/[\s-]/g, '').toUpperCase();
}

export function validRoomCode(code) {
  return /^[A-HJ-NP-Z2-9]{6}$/.test(code) && /[A-Z]/.test(code) && /[2-9]/.test(code);
}
