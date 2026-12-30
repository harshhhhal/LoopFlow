import { collection, doc, getDocFromServer, getDocsFromServer, query, where, limit, Timestamp, writeBatch } from '../vendor/firebase.js';

export async function purgeRoom(db, id) {
  while (true) {
    const page = await getDocsFromServer(query(collection(db, 'expiryTickets'), where('sessionId', '==', id), limit(8)));
    if (page.empty) return;
    const batch = writeBatch(db);
    for (const ticket of page.docs) {
      batch.delete(doc(db, 'sessions', id, ticket.get('kind'), ticket.id));
      batch.delete(ticket.ref);
    }
    await batch.commit();
    if (page.size < 8) return;
  }
}

// Only an authenticated administrator can clean up expired support and pairing metadata.
export async function maintainRecords(db) {
  const now = Date.now() - 60000;
  for (const [name, field, days] of [['joinLimits','checkedAt',1],['contactLimits','sentAt',1],['contactRequests','retentionStart',90],['cleanup','expiresAt',0],['invites','expiresAt',0]]) {
    const cutoff = Timestamp.fromMillis(now - days * 86400000);
    const page = await getDocsFromServer(query(collection(db, name), where(field,'<=',cutoff),limit(100)));
    for (const item of page.docs) {
      const batch = writeBatch(db);
      if (name === 'cleanup') {
        const room = doc(db, 'sessions', item.id);
        const session = await getDocFromServer(room);
        if (session?.get('status') === 'active') batch.update(room, {status:'expired',activeUsers:0,guestId:null});
        batch.delete(doc(db,'pairings',item.id));
      }
      batch.delete(item.ref);
      await batch.commit();
    }
  }
}
