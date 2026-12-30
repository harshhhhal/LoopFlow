import { Timestamp, FieldPath } from 'firebase-admin/firestore';

// Expiring work lives separately from the permanent, content-free reporting rows.
// A failed batch leaves the queue item in place for the next run.
export async function cleanup(db, { now = Date.now(), deadline = Infinity, budget = 5000, sessionId = null } = {}) {
  const cutoff = ms => Timestamp.fromMillis(now - ms);
  let removed = 0;
  const remaining = () => Date.now() < deadline ? Math.max(0, budget - removed) : 0;
  async function drain(query, pageSize = 200) {
    while (remaining()) {
      const size = Math.min(pageSize, remaining());
      const page = await query.select().limit(size).get();
      if (page.empty) return true;
      const batch = db.batch();
      for (const item of page.docs) batch.delete(item.ref, { lastUpdateTime: item.updateTime });
      await batch.commit();
      removed += page.size;
      if (page.size < size) return true;
    }
    return false;
  }

  const jobs = db.collection('cleanup');
  const queue = sessionId
    ? [await jobs.doc(sessionId).get()].filter(job => job.exists)
    : (await jobs.where('expiresAt', '<=', cutoff(0)).limit(200).get()).docs;
  for (const job of queue) {
    if (!remaining()) break;
    const session = db.collection('sessions').doc(job.id);
    if (sessionId) {
      const state = await session.get();
      if (!state.exists || (state.get('status') === 'active' && state.get('expiresAt').toMillis() > now)) {
        throw Error('Close the room before removing content.');
      }
    }
    if (!await drain(session.collection('entries'), 10) || !await drain(session.collection('parts'), 16)) break;
    const invite = db.collection('invites').doc(job.get('code'));
    await db.runTransaction(async tx => {
      const [link, metadata] = await Promise.all([tx.get(invite), tx.get(session)]);
      // A different session can already be using this six-digit code.
      if (link.get('sessionId') === session.id) tx.delete(invite);
      if (metadata.exists) tx.update(session, {
        guestId: null, activeUsers: 0, clearing: false,
        status: metadata.get('status') === 'deleted' ? 'deleted' : 'expired'
      });
      tx.delete(db.collection('pairings').doc(job.id));
      tx.delete(job.ref);
    });
    removed += 3;
  }
  if (sessionId) return { removed, more: !remaining() };
  await drain(db.collection('contactLimits').where('sentAt', '<=', cutoff(86400000)));
  // Older submissions predate the disclosed retention policy. Leave those for review.
  await drain(db.collection('contactRequests').where('retentionStart', '<=', cutoff(90 * 86400000)));
  return { removed, more: !remaining() || queue.length === 200 };
}

// Read only projected metadata, including orphaned file and message records.
// Names derived from paths make interrupted imports safe to run again.
export async function importUsage(db, apply = false, verify = false) {
  if (apply && verify) throw Error('Verify only after the import has finished.');
  const { createHash } = await import('node:crypto');
  const id = path => 'legacy-' + createHash('sha256').update(path).digest('hex').slice(0, 20);
  const counts = { rooms: 0, activeRooms: 0, text: 0, file: 0, bytes: 0, orphanEvents: 0, skipped: 0 };
  const rooms = new Set();
  const checks = [];
  if (verify) Object.assign(counts, { missing: 0, mismatched: 0 });
  async function compare() {
    const expected = new Map(checks.splice(0));
    const actual = await db.getAll(...Array.from(expected.keys(), path => db.doc(path)));
    for (const row of actual) {
      if (!row.exists) { counts.missing++; continue; }
      const data = expected.get(row.ref.path);
      if (Object.keys(row.data()).length !== Object.keys(data).length ||
          Object.entries(data).some(([field, value]) => value instanceof Timestamp
            ? !value.isEqual(row.get(field)) : value !== row.get(field))) counts.mismatched++;
    }
  }
  let batch = db.batch(), pending = 0;
  async function save(target, data) {
    if (verify) {
      checks.push([target.path, data]);
      if (checks.length === 100) await compare();
    }
    if (!apply) return;
    batch.set(target, data);
    if (++pending === 300) {
      await batch.commit();
      batch = db.batch();
      pending = 0;
    }
  }
  async function* rows(query) {
    let cursor;
    do {
      const page = await (cursor ? query.startAfter(cursor) : query).limit(250).get();
      yield* page.docs;
      cursor = page.size === 250 && page.docs.at(-1);
    } while (cursor);
  }
  for await (const row of rows(db.collection('rooms').select('createdAt','expiresAt','ownerId','status'))) {
    const { createdAt, expiresAt, ownerId } = row.data();
    if (!createdAt?.toMillis || !expiresAt?.toMillis) { counts.skipped++; continue; }
    if (row.get('status') === 'active' && expiresAt.toMillis() > Date.now()) counts.activeRooms++;
    rooms.add(row.ref.path);
    await save(db.collection('sessions').doc(id(row.ref.path)), {
      createdAt, expiresAt, ownerId: typeof ownerId === 'string' ? ownerId : null,
      status: 'expired', activeUsers: 0, guestId: null, clearing: false
    });
    counts.rooms++;
  }
  for (const name of ['messages','files']) {
    const kind = name === 'messages' ? 'text' : 'file';
    const query = db.collectionGroup(name).orderBy(FieldPath.documentId())
      .select('type','createdAt','uploadedAt','fileSize','size');
    for await (const row of rows(query)) {
      if (!/^rooms\/[^/]+\/(messages|files)\/[^/]+$/.test(row.ref.path)) continue;
      const data = row.data();
      if (kind === 'text' && data.type !== 'text') continue;
      const createdAt = kind === 'file' ? data.uploadedAt : data.createdAt;
      if (!createdAt?.toMillis) { counts.skipped++; continue; }
      const bytes = Number(data.fileSize ?? data.size);
      const fileSize = kind === 'file' && Number.isSafeInteger(bytes) && bytes > 0 ? bytes : 0;
      counts.bytes += fileSize;
      if (!rooms.has(row.ref.parent.parent.path)) counts.orphanEvents++;
      await save(db.collection('usageEvents').doc(id(row.ref.path)), {
        sessionId: id(row.ref.parent.parent.path), kind, createdAt,
        fileSize
      });
      counts[kind]++;
    }
  }
  if (pending) await batch.commit();
  if (checks.length) await compare();
  return counts;
}
