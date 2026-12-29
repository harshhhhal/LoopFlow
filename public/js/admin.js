import { initializeApp } from 'https://www.gstatic.com/firebasejs/11.3.0/firebase-app.js';
import { getAuth, GoogleAuthProvider, getRedirectResult, onAuthStateChanged, signInWithPopup, signInWithRedirect, signOut } from 'https://www.gstatic.com/firebasejs/11.3.0/firebase-auth.js';
import { collection, collectionGroup, getDocs, getFirestore, query, Timestamp, where } from 'https://www.gstatic.com/firebasejs/11.3.0/firebase-firestore.js';
import { firebaseConfig, firebaseReady } from './firebase.js';

const $ = selector => document.querySelector(selector);
const signInPanel = $('#admin-signin');
const statusMessage = $('#admin-status');
const signInButton = $('#google-signin');
const dashboard = $('#admin-dashboard');
const errorMessage = $('#admin-error');
const rangeLabel = $('#admin-range');
const periodButtons = [...document.querySelectorAll('[data-period]')];
const metricFields = ['users', 'filesTransferred', 'messagesExchanged', 'roomsCreated'];
const periodLabels = { today: 'Today', week: 'Last 7 days', month: 'Last 30 days', year: 'Last 365 days' };
const periodDays = { today: 1, week: 7, month: 30, year: 365 };
const chartColors = { users: '#7956d8', rooms: '#189b74', messages: '#df8b2d', files: '#d65376' };
let activePeriod = 'today';
let customRange = null;
let requestNumber = 0;
let adminAuth;
let firestoreDb;

const utcToday = new Date();
const utcTodayKey = dateKey(utcToday);
const utcWeekAgoKey = dateKey(new Date(utcToday.getTime() - 6 * 86400000));
$('#admin-from').max = utcTodayKey;
$('#admin-to').max = utcTodayKey;
$('#admin-from').value = utcWeekAgoKey;
$('#admin-to').value = utcTodayKey;

function showError(message) { errorMessage.textContent = message; errorMessage.hidden = false; }
function setPeriod(period) { activePeriod = period; customRange = null; periodButtons.forEach(button => button.setAttribute('aria-pressed', String(button.dataset.period === period))); }
function dateKey(date) { return date.toISOString().slice(0, 10); }
function asDate(value) { if (!value) return null; if (value.toDate) return value.toDate(); if (value.seconds) return new Date(Number(value.seconds) * 1000); return typeof value === 'number' ? new Date(value) : new Date(value); }
function formatDate(value, includeTime = true) { const date = asDate(value); if (!date || Number.isNaN(date.getTime())) return '—'; return new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', day: '2-digit', month: 'short', ...(includeTime ? { hour: '2-digit', minute: '2-digit' } : {}) }).format(date); }
function durationLabel(created, expires) { const minutes = Math.max(0, Math.round((asDate(expires) - asDate(created)) / 60000)); return minutes >= 60 ? `${Math.floor(minutes / 60)}h${minutes % 60 ? ` ${minutes % 60}m` : ''}` : `${minutes}m`; }
function rangeFor(period) { const now = new Date(); const today = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())); if (customRange) { return { start: new Date(`${customRange.from}T00:00:00.000Z`), end: new Date(`${customRange.to}T23:59:59.999Z`), label: `${customRange.from} – ${customRange.to}` }; } const start = new Date(today.getTime() - (periodDays[period] - 1) * 86400000); return { start, end: now, label: `${periodLabels[period]} · ${dateKey(start)} – ${dateKey(today)}` }; }
function range(field, start, end) { return [where(field, '>=', Timestamp.fromDate(start)), where(field, '<=', Timestamp.fromDate(end))]; }

async function loadMetrics(period) {
  const { start, end, label } = rangeFor(period);
  const roomsQuery = query(collection(firestoreDb, 'rooms'), ...range('createdAt', start, end));
  const usersQuery = query(collection(firestoreDb, 'analyticsUsers'), ...range('firstSeenAt', start, end));
  const messagesQuery = query(collectionGroup(firestoreDb, 'messages'), where('type', '==', 'text'), ...range('createdAt', start, end));
  const filesQuery = query(collectionGroup(firestoreDb, 'files'), ...range('uploadedAt', start, end));
  const [usersSnapshot, roomsSnapshot, messagesSnapshot, filesSnapshot] = await Promise.all([getDocs(usersQuery), getDocs(roomsQuery), getDocs(messagesQuery), getDocs(filesQuery)]);
  const userIds = new Set(usersSnapshot.docs.map(user => user.id));
  roomsSnapshot.docs.forEach(room => { if (room.data().ownerId) userIds.add(room.data().ownerId); });
  const roomData = roomsSnapshot.docs.map(room => ({ id: room.id, ...room.data() })).sort((a, b) => asDate(b.createdAt) - asDate(a.createdAt));
  const records = { users: usersSnapshot.docs.map(item => item.data()), rooms: roomData, messages: messagesSnapshot.docs.map(item => item.data()), files: filesSnapshot.docs.map(item => item.data()) };
  return { totals: { users: userIds.size, roomsCreated: roomData.length, filesTransferred: records.files.length, messagesExchanged: records.messages.length }, records, label };
}

function bucketRecords(data, start, end) {
  const span = end - start; const unit = span > 120 * 86400000 ? 'month' : span > 45 * 86400000 ? 'week' : 'day'; const buckets = new Map(); const cursor = new Date(start);
  while (cursor <= end) { const key = unit === 'month' ? `${cursor.getUTCFullYear()}-${String(cursor.getUTCMonth() + 1).padStart(2, '0')}` : dateKey(cursor); buckets.set(key, { key, date: new Date(cursor), users: 0, rooms: 0, messages: 0, files: 0 }); cursor.setUTCDate(cursor.getUTCDate() + (unit === 'week' ? 7 : 1)); if (unit === 'month') { cursor.setUTCDate(1); cursor.setUTCMonth(cursor.getUTCMonth() + 1); } }
  const find = value => { const date = asDate(value); if (!date) return null; const key = unit === 'month' ? `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}` : dateKey(date); return buckets.get(key) || [...buckets.values()].find(bucket => Math.abs(bucket.date - date) < 7 * 86400000); };
  data.users.forEach(item => { const bucket = find(item.firstSeenAt); if (bucket) bucket.users++; }); data.rooms.forEach(item => { const bucket = find(item.createdAt); if (bucket) bucket.rooms++; }); data.messages.forEach(item => { const bucket = find(item.createdAt); if (bucket) bucket.messages++; }); data.files.forEach(item => { const bucket = find(item.uploadedAt); if (bucket) bucket.files++; }); return [...buckets.values()];
}
function renderTrend(data) {
  const { start, end } = rangeFor(activePeriod); const buckets = bucketRecords(data.records, start, end); const chart = $('#admin-trend-chart'); const width = 720; const height = 210; const pad = { x: 10, y: 12 }; const max = Math.max(1, ...buckets.flatMap(item => [item.users, item.rooms, item.messages, item.files])); const points = key => buckets.map((item, index) => `${pad.x + (index / Math.max(1, buckets.length - 1)) * (width - pad.x * 2)},${height - pad.y - (item[key] / max) * (height - pad.y * 2)}`).join(' '); const grid = [0.25, 0.5, 0.75, 1].map(level => `<line x1="${pad.x}" x2="${width - pad.x}" y1="${height - pad.y - level * (height - pad.y * 2)}" y2="${height - pad.y - level * (height - pad.y * 2)}" class="chart-grid"/>`).join(''); chart.innerHTML = `<svg viewBox="0 0 ${width} ${height}" preserveAspectRatio="none" aria-hidden="true">${grid}${Object.keys(chartColors).map(key => `<polyline points="${points(key)}" fill="none" stroke="${chartColors[key]}" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/>`).join('')}</svg>`; $('#admin-chart-axis').innerHTML = buckets.filter((_, index) => index === 0 || index === buckets.length - 1 || index === Math.floor(buckets.length / 2)).map(item => `<span>${formatDate(item.date, false)}</span>`).join('');
}
function renderMix(totals) { const items = [['Rooms', totals.roomsCreated, 'rooms'], ['Messages', totals.messagesExchanged, 'messages'], ['Files', totals.filesTransferred, 'files']]; const total = Math.max(1, items.reduce((sum, item) => sum + item[1], 0)); $('#admin-mix').innerHTML = items.map(([label, value, key]) => `<div class="admin-mix-row"><span>${label}</span><div class="admin-mix-track"><div class="admin-mix-fill" style="width:${Math.max(value ? 4 : 0, value / total * 100)}%;background:${chartColors[key]}"></div></div><strong>${value.toLocaleString()}</strong></div>`).join(''); }
function renderRooms(rooms) { const body = $('#admin-recent-rooms'); $('#admin-rooms-empty').hidden = rooms.length > 0; body.innerHTML = rooms.map(room => `<tr><td>${room.id}</td><td>${formatDate(room.createdAt)}</td><td>${formatDate(room.expiresAt)}</td><td>${durationLabel(room.createdAt, room.expiresAt)}</td><td><span class="room-status ${room.status === 'active' ? 'active' : 'deleted'}">${room.status || 'unknown'}</span></td><td>${Number(room.activeUsers || 0)}</td><td class="room-owner">${room.ownerId ? `${room.ownerId.slice(0, 8)}…` : '—'}</td></tr>`).join(''); }
async function refreshMetrics() { if (!firestoreDb) return; const thisRequest = ++requestNumber; errorMessage.hidden = true; dashboard.classList.add('admin-loading'); rangeLabel.textContent = `Loading ${customRange ? 'custom range' : periodLabels[activePeriod].toLowerCase()}…`; try { const data = await loadMetrics(activePeriod); if (thisRequest !== requestNumber) return; metricFields.forEach(metric => { $(`[data-metric="${metric}"]`).textContent = Number(data.totals[metric]).toLocaleString(); }); rangeLabel.textContent = `${data.label} (UTC) · Updated ${new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit', timeZone: 'UTC' }).format(new Date())}`; renderTrend(data); renderMix(data.totals); renderRooms(data.records.rooms); dashboard.classList.remove('admin-loading'); } catch (error) { if (thisRequest !== requestNumber) return; dashboard.classList.remove('admin-loading'); showError(error.code === 'permission-denied' ? 'Firestore denied the metrics query. Deploy the updated rules and confirm this Google account is allowlisted.' : error.message || 'Could not load metrics. Please try again.'); rangeLabel.textContent = ''; } }

$('#theme-toggle').addEventListener('click', () => { document.documentElement.classList.toggle('dark'); localStorage.setItem('loopflow_theme', document.documentElement.classList.contains('dark') ? 'dark' : 'light'); window.lucide?.createIcons(); });
signInButton.addEventListener('click', async () => { if (!adminAuth) return; signInButton.disabled = true; statusMessage.textContent = 'Opening Google sign-in…'; const provider = new GoogleAuthProvider(); provider.setCustomParameters({ prompt: 'select_account' }); try { await signInWithPopup(adminAuth, provider); } catch (error) { if (error.code === 'auth/popup-blocked') { statusMessage.textContent = 'Popup blocked. Continuing with Google redirect…'; try { await signInWithRedirect(adminAuth, provider); return; } catch (redirectError) { statusMessage.textContent = `Google sign-in failed: ${redirectError.message || 'Redirect sign-in was blocked.'}`; } } else if (error.code !== 'auth/popup-closed-by-user' && error.code !== 'auth/cancelled-popup-request') statusMessage.textContent = `Google sign-in failed: ${error.message || 'Please try again.'}`; } finally { signInButton.disabled = false; } });
$('#google-signout').addEventListener('click', () => signOut(adminAuth)); $('#admin-refresh').addEventListener('click', refreshMetrics); periodButtons.forEach(button => button.addEventListener('click', () => { if (button.dataset.period !== activePeriod || customRange) { setPeriod(button.dataset.period); refreshMetrics(); } })); $('#admin-custom-range').addEventListener('submit', event => { event.preventDefault(); const from = $('#admin-from').value; const to = $('#admin-to').value; if (!from || !to || from > to) { showError('Choose a valid UTC date range.'); return; } customRange = { from, to }; periodButtons.forEach(button => button.setAttribute('aria-pressed', 'false')); refreshMetrics(); });
if (firebaseReady) { const adminApp = initializeApp(firebaseConfig, 'loopflow-admin'); adminAuth = getAuth(adminApp); firestoreDb = getFirestore(adminApp); getRedirectResult(adminAuth).then(() => onAuthStateChanged(adminAuth, async user => { if (!user) { dashboard.hidden = true; signInPanel.hidden = false; signInButton.hidden = false; return; } statusMessage.textContent = 'Checking admin access…'; signInButton.hidden = true; $('#admin-email').textContent = user.email || ''; await refreshMetrics(); if (adminAuth.currentUser?.uid !== user.uid) return; signInPanel.hidden = true; dashboard.hidden = false; })).catch(error => { statusMessage.textContent = `Google sign-in failed: ${error.message || 'Please try again.'}`; }); } else { signInButton.disabled = true; statusMessage.textContent = 'Firebase is not configured for this deployment.'; }
window.lucide?.createIcons();
