import { initializeApp, getApps } from 'firebase/app';
import { getFirestore, collection, query, where, limit, getDocs, writeBatch, doc, Timestamp } from 'firebase/firestore/lite';

// Uses the same public-client permissions as any visitor. No service account.
export async function sweep(db, deadline = Date.now() + 50000) {
  const cutoff = Timestamp.fromMillis(Date.now() - 60000);
  let removed = 0;
  while (Date.now() < deadline && removed < 2000) {
    const page = await getDocs(query(collection(db,'expiryTickets'),where('expiresAt','<=',cutoff),limit(8)));
    if (page.empty) return { removed, more: false };
    const batch = writeBatch(db);
    for (const ticket of page.docs) {
      batch.delete(doc(db,'sessions',ticket.get('sessionId'),ticket.get('kind'),ticket.id));
      batch.delete(ticket.ref);
    }
    await batch.commit();
    removed += page.size;
  }
  return { removed, more: true };
}

export default {
  async fetch(request) {
    const secret = process.env.CRON_SECRET;
    if (!secret || request.method !== 'GET' || request.headers.get('authorization') !== 'Bearer ' + secret) {
      return new Response(null, { status: 401 });
    }
    try {
      const app = getApps().find(app => app.name === 'sweep') ||
        initializeApp({projectId:process.env.LOOPFLOW_FIREBASE_PROJECT || 'loopflow-37120'},'sweep');
      return Response.json(await sweep(getFirestore(app)), { headers: { 'Cache-Control': 'no-store' } });
    } catch {
      return new Response('Cleanup failed. Check Firestore rules and quota.', {status:500});
    }
  }
};
