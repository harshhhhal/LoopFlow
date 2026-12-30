import { db, ensureAnonymousUser } from './firebase.js';
import { activeRoom } from './room.js';
import { seal, unseal } from './crypto.js';
import { Bytes, Timestamp, collection, doc, getDocFromServer, onSnapshot, query, orderBy,
  serverTimestamp, writeBatch } from '../vendor/firebase.js';
import { MAX_FILE_SIZE, FILE_LIMIT_MESSAGE, getMimeType } from './utils.js';

const chunkSize = 512 * 1024;
const encoder = new TextEncoder();
const decoder = new TextDecoder();

function track(batch, room, ref) {
  batch.set(doc(db, 'expiryTickets', ref.id), {
    sessionId: room.id, kind: ref.parent.id, expiresAt: Timestamp.fromMillis(room.expires)
  });
}

function context(ref, senderId, kind, bytes) {
  return JSON.stringify([ref.path, senderId, kind, bytes]);
}

// Only completed entries get an event. The rules require both halves in one commit.
async function publish(room, ref, senderId, kind, fileSize, record, signal) {
  const plaintext = encoder.encode(JSON.stringify(record));
  const encrypted = await seal(room.key, context(ref, senderId, kind, fileSize), plaintext);
  const batch = writeBatch(db);
  const createdAt = serverTimestamp();
  track(batch, room, ref);
  batch.set(ref, { senderId, kind, fileSize, createdAt, payload: Bytes.fromUint8Array(encrypted) });
  if (kind !== 'cancel') {
    batch.set(doc(db, 'usageEvents', ref.id), { sessionId: room.id, kind, fileSize, createdAt });
  }
  signal?.throwIfAborted();
  await batch.commit();
}

export async function sendRoomMessage(code, record) {
  const room = activeRoom(code);
  const user = await ensureAnonymousUser();
  const kind = record.type === 'text' ? 'text' : 'cancel';
  await publish(room, doc(collection(room.ref, 'entries')), user.uid, kind, 0, record);
}

async function readEntry(room, snap) {
  const { payload, kind, senderId, fileSize, createdAt } = snap.data({ serverTimestamps: 'estimate' });
  const data = await unseal(room.key, context(snap.ref, senderId, kind, fileSize), payload.toUint8Array());
  const record = JSON.parse(decoder.decode(data));
  if (kind === 'file') {
    const count = Math.ceil(fileSize / chunkSize);
    if (record.isChunked) record.fileURL = 'chunked:' + snap.id + ':' + count;
    else if (!/^data:[\w.+/-]*;base64,[A-Za-z0-9+/]*={0,2}$/.test(record.fileURL)) throw Error('Invalid file');
    record.fileSize = fileSize;
    record.uploadedAt = createdAt;
  }
  if (kind === 'cancel') {
    record.type = record.type === 'uploading-folder' ? 'uploading-folder' : 'uploading';
    record.status = 'cancelled';
  } else record.type = kind;
  return { ...record, id: snap.id, senderId, createdAt };
}

export function watchEntries(code, messages, files, onError, onSync = () => {}) {
  const room = activeRoom(code);
  const entries = query(collection(room.ref, 'entries'), orderBy('createdAt'));
  let stop, retry, hiddenAt;
  let attempts = 0;
  let closed = false;
  function listen() {
    if (closed) return;
    clearTimeout(retry);
    stop?.();
    const cache = new Map();
    let version = 0;
    const unsubscribe = onSnapshot(entries, { includeMetadataChanges: true }, async snap => {
      if (stop !== unsubscribe) return;
      if (!snap.metadata.fromCache) {
        attempts = 0;
        onSync(true);
      } else if (version) onSync(false);
      const changes = snap.docChanges();
      if (version && !changes.length) return;
      const latest = ++version;
      for (const change of changes) {
        if (change.type === 'removed') cache.delete(change.doc.id);
        else cache.set(change.doc.id, readEntry(room, change.doc).catch(error => {
          if (stop === unsubscribe) onError(error);
          return null;
        }));
      }
      const rows = (await Promise.all(snap.docs.map(item => cache.get(item.id)))).filter(Boolean);
      if (stop !== unsubscribe || latest !== version) return;
      files(rows.filter(item => item.type === 'file').reverse());
      messages(rows);
    }, error => {
      if (stop !== unsubscribe) return;
      stop = null;
      // Firestore ends the subscription after calling its error handler.
      if (!['unavailable','cancelled','unknown','internal','aborted','deadline-exceeded'].includes(error.code)) {
        close();
        onError(error);
        return;
      }
      onSync(false);
      retry = setTimeout(listen, Math.min(30000, 1000 * 2 ** attempts++));
    });
    stop = unsubscribe;
  }
  function offline() { onSync(false); }
  function visibilityChanged() {
    if (document.hidden) hiddenAt = Date.now();
    else {
      if (hiddenAt && Date.now() - hiddenAt >= 15000) listen();
      hiddenAt = null;
    }
  }
  function close() {
    closed = true;
    clearTimeout(retry);
    stop?.();
    stop = null;
    window.removeEventListener('online', listen);
    window.removeEventListener('offline', offline);
    document.removeEventListener('visibilitychange', visibilityChanged);
  }
  window.addEventListener('online', listen);
  window.addEventListener('offline', offline);
  document.addEventListener('visibilitychange', visibilityChanged);
  listen();
  return close;
}

function inlineFile(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

export async function uploadRoomFile(code, file, onProgress, signal, _senderId, senderName, clientCreatedAt) {
  if (file.size > MAX_FILE_SIZE) throw Error(FILE_LIMIT_MESSAGE);
  const room = activeRoom(code);
  const { uid } = await ensureAnonymousUser();
  const ref = doc(collection(room.ref, 'entries'));
  const record = {
    fileName: file.name, filePath: file.webkitRelativePath || file.name,
    fileType: getMimeType(file.name, file.type), senderName, clientCreatedAt
  };
  const written = [];
  try {
    if (file.size <= 300 * 1024) {
      record.fileURL = await inlineFile(file);
    } else {
      record.isChunked = true;
      const count = Math.ceil(file.size / chunkSize);
      for (let start = 0; start < count; start += 4) {
        const writes = Array.from({ length: Math.min(4, count - start) }, async (_, offset) => {
          const index = start + offset;
          const part = doc(room.ref, 'parts', ref.id + '-' + index);
          const bytes = await file.slice(index * chunkSize, (index + 1) * chunkSize).arrayBuffer();
          const encrypted = await seal(room.key, part.path, bytes);
          signal.throwIfAborted();
          const batch = writeBatch(db);
          track(batch, room, part);
          batch.set(part, { senderId: uid, payload: Bytes.fromUint8Array(encrypted) });
          await batch.commit();
          written.push(part);
          onProgress(Math.round(95 * written.length / count));
        });
        const failure = (await Promise.allSettled(writes)).find(item => item.status === 'rejected');
        if (failure) throw failure.reason;
      }
    }
    await publish(room, ref, uid, 'file', file.size, record, signal);
    onProgress(100);
  } catch (error) {
    if (written.length) {
      for (let i = 0; i < written.length; i += 8) {
        const cleanup = writeBatch(db);
        written.slice(i, i + 8).forEach(part => {
          cleanup.delete(part);
          cleanup.delete(doc(db, 'expiryTickets', part.id));
        });
        await cleanup.commit().catch(() => {});
      }
    }
    throw error;
  }
}

export async function downloadChunks(code, fileId, mimeType, onProgress) {
  const room = activeRoom(code);
  const metadata = await getDocFromServer(doc(room.ref, 'entries', fileId));
  const size = metadata.get('fileSize');
  if (metadata.get('kind') !== 'file' || !Number.isSafeInteger(size) || size > MAX_FILE_SIZE) throw Error('Invalid file');
  const parts = [];
  let loaded = 0;
  for (let i = 0; i < Math.ceil(size / chunkSize); i++) {
    const part = await getDocFromServer(doc(room.ref, 'parts', fileId + '-' + i));
    if (part.get('senderId') !== metadata.get('senderId')) throw Error('Missing file part');
    const bytes = await unseal(room.key, part.ref.path, part.get('payload').toUint8Array());
    parts.push(bytes);
    loaded += bytes.length;
    onProgress?.(loaded, size);
  }
  if (loaded !== size) throw Error('Incomplete file');
  return new Blob(parts, { type: mimeType });
}
