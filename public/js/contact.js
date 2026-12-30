import { auth, db, ensureAnonymousUser } from './firebase.js';
import { collection, doc, runTransaction, serverTimestamp } from 'https://www.gstatic.com/firebasejs/11.3.0/firebase-firestore.js';

export async function submitContact(data) {
  await auth.authStateReady();
  const user = auth.currentUser || await ensureAnonymousUser();
  if (!user) throw new Error('Sign-in unavailable');
  const request = doc(collection(db, 'contactRequests'));
  const limit = doc(db, 'contactLimits', user.uid);
  await runTransaction(db, async transaction => {
    const previous = await transaction.get(limit);
    if (previous.exists() && Date.now() - previous.get('sentAt').toMillis() < 60000) {
      throw Object.assign(new Error('Please wait'), { code: 'contact-limit' });
    }
    transaction.set(limit, { requestId: request.id, sentAt: serverTimestamp() });
    transaction.set(request, { ...data, createdAt: serverTimestamp() });
  });
}
