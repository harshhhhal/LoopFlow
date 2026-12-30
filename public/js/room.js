import { purgeRoom } from './purge.js';
import { RoomNotice } from './utils.js';
import { db, ensureAnonymousUser } from './firebase.js';
import { doc, getDocFromServer, getDocsFromServer, collection, onSnapshot, setDoc, updateDoc,
  serverTimestamp, Timestamp, runTransaction, writeBatch, limit, query } from '../vendor/firebase.js';
import { encode, decode, contentKey, keyPair, pairDevices, seal, unseal } from './crypto.js';

const storageName = 'loopflow_private_room';
let current;
let expiryTimer;
const unavailable = () => new RoomNotice('Room unavailable. Check the code or ask the host to create a new room.');

export { makeRoomCode } from './room-code.js';

function restored() {
  const saved = JSON.parse(sessionStorage.getItem(storageName) || 'null');
  if (saved?.expires > Date.now()) return saved;
  sessionStorage.removeItem(storageName);
  return null;
}

export function forgetRoom(code) {
  if (current?.code !== code) return;
  clearTimeout(expiryTimer);
  current = null;
  sessionStorage.removeItem(storageName);
}

export function activeRoom(code) {
  if (current?.code !== code || current.expires <= Date.now()) throw unavailable();
  return current;
}

async function remember(data) {
  sessionStorage.setItem(storageName, JSON.stringify(data));
  current = { ...data, ref: doc(db, 'sessions', data.id), key: await contentKey(decode(data.secret)) };
  clearTimeout(expiryTimer);
  expiryTimer = setTimeout(() => forgetRoom(data.code), Math.max(0, data.expires - Date.now()));
}

async function signIn() {
  if (!crypto.subtle) throw new RoomNotice('Open LoopFlow over HTTPS to use encrypted rooms.');
  const user = await ensureAnonymousUser();
  if (!user) throw new RoomNotice('Could not sign in. Please try again.');
  return user.uid;
}

export async function createRoom(code, lifetimeMinutes = 30) {
  const [ownerId, keys] = await Promise.all([signIn(), keyPair()]);
  const session = doc(collection(db, 'sessions'));
  const secret = encode(crypto.getRandomValues(new Uint8Array(32)));
  const expiresAt = Timestamp.fromMillis(Date.now() + Number(lifetimeMinutes) * 60000);
  const batch = writeBatch(db);
  batch.set(session, {
    roomCode: code, ownerId, guestId: null, activeUsers: 1, status: 'active', clearing: false,
    createdAt: serverTimestamp(), expiresAt, lifetimeMinutes: Number(lifetimeMinutes)
  });
  batch.set(doc(db, 'invites', code), { sessionId: session.id, publicKey: keys.publicKey, expiresAt });
  batch.set(doc(db, 'cleanup', session.id), { code, expiresAt });
  await batch.commit();
  await remember({ code, id: session.id, expires: expiresAt.toMillis(), secret, privateKey: keys.privateKey });
  return { roomId: code, mode: 'firebase', expiresAt };
}

// A request is visible only to its author and the host. A timed-out request can be replaced.
async function requestAccess(invite, uid) {
  const { sessionId: id, publicKey } = invite;
  const ref = doc(db, 'pairings', id);
  const guest = await keyPair();
  const key = await pairDevices(guest.privateKey, publicKey, id);
  await setDoc(ref, { uid, publicKey: guest.publicKey, sentAt: serverTimestamp(), wrapped: null })
    .catch(() => { throw new RoomNotice('Room full or another request is pending. Try again in a minute.'); });
  const wrapped = await new Promise((resolve, reject) => {
    const finish = result => {
      clearTimeout(timer);
      stop();
      if (result) resolve(result);
      else reject(new RoomNotice('Could not connect. Keep the host screen open and try again.'));
    };
    const timer = setTimeout(() => finish(null), 60000);
    const stop = onSnapshot(ref, snap => {
      if (!snap.exists() || snap.get('publicKey') !== guest.publicKey) finish(null);
      else if (snap.get('wrapped')) finish(snap.get('wrapped'));
    }, () => finish(null));
  });
  return encode(await unseal(key, id + '/' + uid, decode(wrapped)));
}

export async function joinRoom(code, { preview = false } = {}) {
  const uid = await signIn();
  const saved = restored();
  let data = saved?.code === code ? saved : null;
  if (!data) {
    // The landing form already reserved this lookup. Carry only public data across navigation.
    const pending = JSON.parse(sessionStorage.getItem('loopflow_pending') || 'null');
    sessionStorage.removeItem('loopflow_pending');
    if (!preview && pending?.code === code && pending.uid === uid && pending.until > Date.now()) {
      data = pending;
    } else {
      await setDoc(doc(db, 'joinLimits', uid), { code, checkedAt: serverTimestamp() })
        .catch(() => { throw new RoomNotice('Wait three seconds before trying another room code.'); });
      const invite = await getDocFromServer(doc(db, 'invites', code)).catch(() => null);
      if (!invite?.exists()) throw unavailable();
      data = { code, id: invite.get('sessionId'), publicKey: invite.get('publicKey'),
        expires: invite.get('expiresAt').toMillis() };
      if (preview) {
        sessionStorage.setItem('loopflow_pending', JSON.stringify({ ...data, uid, until: Date.now() + 15000 }));
        return;
      }
    }
    const secret = await requestAccess({sessionId: data.id, publicKey: data.publicKey}, uid);
    data = { code, id: data.id, expires: data.expires, secret };
  }
  if (preview) return;
  const session = doc(db, 'sessions', data.id);
  const room = (await getDocFromServer(session).catch(() => null))?.data();
  if (!room || room.status !== 'active' || room.expiresAt.toMillis() <= Date.now()) throw unavailable();
  await remember(data);
  return { room };
}

async function connectGuest(room, request, stillWatching) {
  const { uid, publicKey, sentAt } = request.data();
  if (!sentAt || sentAt.toMillis() + 60000 <= Date.now()) return;
  const key = await pairDevices(room.privateKey, publicKey, room.id);
  if (!stillWatching()) return;
  const wrapped = encode(await seal(key, room.id + '/' + uid, decode(room.secret)));
  await runTransaction(db, async tx => {
    const latest = await tx.get(request.ref);
    if (!latest.exists() || latest.get('publicKey') !== publicKey || latest.get('uid') !== uid || latest.get('wrapped')) return;
    tx.update(request.ref, { wrapped });
    tx.update(room.ref, { guestId: uid, activeUsers: 2 });
  });
}

export function watchRoom(code, onRoom, onError) {
  const room = activeRoom(code);
  let watching = true;
  const stop = onSnapshot(room.ref, snap => onRoom(snap.data() || null), onError);
  const stopRequests = room.privateKey && onSnapshot(doc(db, 'pairings', room.id), snap => {
    if (snap.exists() && !snap.get('wrapped') && !snap.metadata.hasPendingWrites) {
      connectGuest(room, snap, () => watching).catch(() => {
        if (watching) console.warn('Could not finish connecting the second device.');
      });
    }
  }, () => {});
  return () => { watching = false; stop(); stopRequests?.(); };
}

export async function leaveRoomPresence(code) {
  const room = activeRoom(code);
  const batch = writeBatch(db);
  batch.update(room.ref, { guestId: null, activeUsers: 1 });
  batch.delete(doc(db, 'pairings', room.id));
  await batch.commit();
  forgetRoom(code);
}

// Freeze writes first, including in-flight uploads. Both collections are flat, even for abandoned files.
async function removeContents(ref) {
  for (const name of ['entries', 'parts']) {
    while (true) {
      const page = await getDocsFromServer(query(collection(ref, name), limit(10)));
      if (page.empty) break;
      const batch = writeBatch(db);
      page.forEach(item => {
        batch.delete(item.ref);
        batch.delete(doc(db, 'expiryTickets', item.id));
      });
      await batch.commit();
      if (page.size < 10) break;
    }
  }
}

export async function clearRoomData(code) {
  const { ref } = activeRoom(code);
  await updateDoc(ref, { clearing: true });
  try { await removeContents(ref); }
  finally { await updateDoc(ref, { clearing: false }); }
}

export async function deleteRoom(code) {
  const { ref, id } = activeRoom(code);
  // Revoke access immediately. Scheduled cleanup covers disconnected clients.
  const batch = writeBatch(db);
  batch.update(ref, { status: 'deleted', guestId: null, activeUsers: 0 });
  batch.delete(doc(db, 'invites', code));
  batch.delete(doc(db, 'pairings', id));
  await batch.commit();
  if (current?.id === id) forgetRoom(code);
  await purgeRoom(db, id).catch(() => {});
}
