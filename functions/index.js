const { initializeApp } = require('firebase-admin/app');
const { createHash } = require('node:crypto');
const { FieldValue, getFirestore, Timestamp } = require('firebase-admin/firestore');
const { getStorage } = require('firebase-admin/storage');
const { onDocumentCreated } = require('firebase-functions/v2/firestore');
const { onCall, HttpsError } = require('firebase-functions/v2/https');
const { onSchedule } = require('firebase-functions/v2/scheduler');
const functionsV1 = require('firebase-functions/v1');
const { logger } = require('firebase-functions');

initializeApp();

const db = getFirestore();
const bucket = getStorage().bucket();
const adminEmails = new Set([
  'harshal6805@gmail.com',
  'neonone739@gmail.com'
]);
const metricFields = ['users', 'filesTransferred', 'messagesExchanged', 'roomsCreated'];
const periodDays = { today: 1, week: 7, month: 30, year: 365 };

function isAdminRequest(request) {
  const token = request.auth?.token;
  return token?.email_verified === true
    && token?.firebase?.sign_in_provider === 'google.com'
    && adminEmails.has(String(token.email || '').toLowerCase());
}

function utcDayStart(date) {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
}

async function recordMetric(eventId, metric, happenedAt) {
  if (!metricFields.includes(metric)) throw new Error(`Unknown analytics metric: ${metric}`);
  const timestamp = new Date(happenedAt);
  if (Number.isNaN(timestamp.getTime())) throw new Error('Analytics event has an invalid timestamp.');

  const dayStart = utcDayStart(timestamp);
  const dayKey = dayStart.toISOString().slice(0, 10);
  const receiptId = createHash('sha256').update(`${metric}:${eventId}`).digest('hex');
  const receiptRef = db.collection('adminMetricReceipts').doc(receiptId);
  const dayRef = db.collection('adminDailyMetrics').doc(dayKey);

  await db.runTransaction(async transaction => {
    const receipt = await transaction.get(receiptRef);
    if (receipt.exists) return;

    transaction.create(receiptRef, { recordedAt: FieldValue.serverTimestamp() });
    transaction.set(dayRef, {
      day: Timestamp.fromDate(dayStart),
      [metric]: FieldValue.increment(1)
    }, { merge: true });
  });
}

exports.trackUserCreated = functionsV1.auth.user().onCreate(async (user, context) => {
  if (user.email || (user.providerData || []).length > 0) return;
  await recordMetric(context.eventId, 'users', context.timestamp);
});

exports.trackRoomCreated = onDocumentCreated('rooms/{roomId}', async event => {
  await recordMetric(event.id, 'roomsCreated', event.time);
});

exports.trackFileTransferred = onDocumentCreated('rooms/{roomId}/files/{fileId}', async event => {
  await recordMetric(event.id, 'filesTransferred', event.time);
});

exports.trackMessageExchanged = onDocumentCreated('rooms/{roomId}/messages/{messageId}', async event => {
  if (event.data?.data()?.type === 'text') {
    await recordMetric(event.id, 'messagesExchanged', event.time);
  }
});

exports.getAdminMetrics = onCall(async request => {
  if (!isAdminRequest(request)) {
    throw new HttpsError('permission-denied', 'Admin access is required.');
  }

  const period = request.data?.period;
  const days = Object.prototype.hasOwnProperty.call(periodDays, period) ? periodDays[period] : 0;
  if (!days) throw new HttpsError('invalid-argument', 'Choose a supported reporting period.');

  const today = utcDayStart(new Date());
  const start = new Date(today.getTime() - (days - 1) * 24 * 60 * 60 * 1000);
  const snapshots = await db.collection('adminDailyMetrics')
    .where('day', '>=', Timestamp.fromDate(start))
    .where('day', '<=', Timestamp.fromDate(today))
    .get();
  const totals = Object.fromEntries(metricFields.map(metric => [metric, 0]));

  for (const snapshot of snapshots.docs) {
    for (const metric of metricFields) totals[metric] += Number(snapshot.get(metric) || 0);
  }

  return {
    totals,
    startDay: start.toISOString().slice(0, 10),
    endDay: today.toISOString().slice(0, 10),
    timezone: 'UTC'
  };
});

exports.deleteExpiredRooms = onSchedule({
  schedule: 'every 5 minutes',
  timeZone: 'UTC',
  retryCount: 3
}, async () => {
  const expiredRooms = await db.collection('rooms')
    .where('expiresAt', '<=', Timestamp.now())
    .orderBy('expiresAt')
    .limit(100)
    .get();

  for (const room of expiredRooms.docs) {
    try {
      await bucket.deleteFiles({ prefix: `rooms/${room.id}/`, force: true });
      await db.recursiveDelete(room.ref);
      logger.info('Deleted expired LoopFlow room and its files.', { roomId: room.id });
    } catch (error) {
      logger.error('Could not fully delete expired LoopFlow room.', { roomId: room.id, error });
      throw error;
    }
  }
});
