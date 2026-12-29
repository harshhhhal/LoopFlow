import { initializeApp } from 'https://www.gstatic.com/firebasejs/11.3.0/firebase-app.js';
import { getAuth, GoogleAuthProvider, getRedirectResult, onAuthStateChanged, signInWithPopup, signInWithRedirect, signOut } from 'https://www.gstatic.com/firebasejs/11.3.0/firebase-auth.js';
import { collection, collectionGroup, deleteDoc, doc, getDocs, getFirestore, query, Timestamp, updateDoc, where } from 'https://www.gstatic.com/firebasejs/11.3.0/firebase-firestore.js';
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
let currentRooms = [];
let selectedRoom = null;
let roomDisplayCount = 10;

function setAdminTab(tab) {
  document.querySelectorAll('[data-admin-tab]').forEach(button => button.setAttribute('aria-selected', String(button.dataset.adminTab === tab)));
  document.querySelectorAll('[data-admin-panel]').forEach(panel => { panel.hidden = panel.dataset.adminPanel !== tab; });
}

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
  const expiredRooms = roomData.filter(room => room.status === 'active' && asDate(room.expiresAt)?.getTime() <= Date.now());
  if (expiredRooms.length) {
    await Promise.all(expiredRooms.map(room => updateDoc(doc(firestoreDb, 'rooms', room.id), { status: 'deleted', activeUsers: 0 })));
    expiredRooms.forEach(room => { room.status = 'deleted'; room.activeUsers = 0; });
  }
  const records = { users: usersSnapshot.docs.map(item => item.data()), rooms: roomData, messages: messagesSnapshot.docs.map(item => item.data()), files: filesSnapshot.docs.map(item => item.data()) };
  return { totals: { users: userIds.size, roomsCreated: roomData.length, filesTransferred: records.files.length, messagesExchanged: records.messages.length }, records, label };
}

function renderInsights(records) {
  const durations = records.rooms.map(room => Math.max(0, (asDate(room.expiresAt) - asDate(room.createdAt)) / 60000)).filter(Number.isFinite);
  const averageDuration = durations.length ? durations.reduce((sum, value) => sum + value, 0) / durations.length : 0;
  const fileVolume = records.files.reduce((sum, file) => sum + Number(file.fileSize || file.size || 0), 0);
  const formatDuration = minutes => minutes >= 60 ? `${(minutes / 60).toFixed(1)}h` : `${Math.round(minutes)}m`;
  const formatBytes = bytes => { if (!bytes) return '0 B'; const units = ['B', 'KB', 'MB', 'GB']; const index = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024))); return `${(bytes / 1024 ** index).toFixed(index ? 1 : 0)} ${units[index]}`; };
  $('[data-insight="avgRoomDuration"]').textContent = durations.length ? formatDuration(averageDuration) : '—';
  $('[data-insight="messagesPerRoom"]').textContent = records.rooms.length ? (records.messages.length / records.rooms.length).toFixed(1) : '0';
  $('[data-insight="filesPerRoom"]').textContent = records.rooms.length ? (records.files.length / records.rooms.length).toFixed(1) : '0';
  $('[data-insight="fileVolume"]').textContent = formatBytes(fileVolume);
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
function renderSelectedRoom() {
  const managementPanel = $('#admin-management-panel');
  const panel = $('#admin-selected-room');
  managementPanel.hidden = !selectedRoom;
  if (!selectedRoom) { panel.innerHTML = ''; return; }
  panel.innerHTML = `<div class="admin-room-detail"><div><span>Room ID</span><strong>${selectedRoom.id}</strong></div><div><span>Status</span><strong>${selectedRoom.status || 'unknown'}</strong></div><div><span>Created (UTC)</span><strong>${formatDate(selectedRoom.createdAt)}</strong></div><div><span>Expires (UTC)</span><strong>${formatDate(selectedRoom.expiresAt)}</strong></div><div><span>Configured duration</span><strong>${durationLabel(selectedRoom.createdAt, selectedRoom.expiresAt)}</strong></div><div><span>Active users</span><strong>${Number(selectedRoom.activeUsers || 0)}</strong></div><div><span>Owner ID</span><strong>${selectedRoom.ownerId || '—'}</strong></div></div><div class="admin-management-actions"><button data-manage="expire" ${selectedRoom.status === 'deleted' ? 'disabled' : ''}>Expire room</button><button class="danger" data-manage="delete">Delete retained data</button></div>`;
  window.lucide?.createIcons();
}
function renderRooms(rooms) { currentRooms = rooms; const visibleRooms = rooms.slice(0, roomDisplayCount); const body = $('#admin-recent-rooms'); $('#admin-rooms-empty').hidden = rooms.length > 0; $('#admin-load-more').hidden = visibleRooms.length >= rooms.length; body.innerHTML = visibleRooms.map(room => `<tr><td>${room.id}</td><td>${formatDate(room.createdAt)}</td><td>${formatDate(room.expiresAt)}</td><td>${durationLabel(room.createdAt, room.expiresAt)}</td><td><span class="room-status ${room.status === 'active' ? 'active' : 'deleted'}">${room.status || 'unknown'}</span></td><td>${Number(room.activeUsers || 0)}</td><td class="room-owner">${room.ownerId ? `${room.ownerId.slice(0, 8)}…` : '—'}</td><td><div class="admin-room-actions"><button data-action="select" data-room-id="${room.id}">Open</button></div></td></tr>`).join(''); }
async function expireRoom(room) { if (!window.confirm(`Expire room ${room.id}? Participants will no longer be able to use it.`)) return; $('#admin-management-status').textContent = `Expiring ${room.id}…`; await updateDoc(doc(firestoreDb, 'rooms', room.id), { status: 'deleted', activeUsers: 0 }); $('#admin-management-status').textContent = `Room ${room.id} expired`; }
async function deleteRoomData(room) { if (!window.confirm(`Delete all retained data for room ${room.id}? This removes messages, files, chunks, and the room record permanently.`)) return; $('#admin-management-status').textContent = `Deleting data for ${room.id}…`; const messages = await getDocs(collection(firestoreDb, 'rooms', room.id, 'messages')); for (const item of messages.docs) await deleteDoc(item.ref); const files = await getDocs(collection(firestoreDb, 'rooms', room.id, 'files')); for (const item of files.docs) { const chunks = await getDocs(collection(firestoreDb, 'rooms', room.id, 'files', item.id, 'chunks')); for (const chunk of chunks.docs) await deleteDoc(chunk.ref); await deleteDoc(item.ref); } await deleteDoc(doc(firestoreDb, 'rooms', room.id)); selectedRoom = null; $('#admin-management-status').textContent = `Room ${room.id} data deleted`; renderSelectedRoom(); await refreshMetrics(); }
async function refreshMetrics() { if (!firestoreDb) return; const thisRequest = ++requestNumber; errorMessage.hidden = true; dashboard.classList.add('admin-loading'); rangeLabel.textContent = `Loading ${customRange ? 'custom range' : periodLabels[activePeriod].toLowerCase()}…`; try { const data = await loadMetrics(activePeriod); if (thisRequest !== requestNumber) return; metricFields.forEach(metric => { $(`[data-metric="${metric}"]`).textContent = Number(data.totals[metric]).toLocaleString(); }); rangeLabel.textContent = `${data.label} (UTC) · Updated ${new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit', timeZone: 'UTC' }).format(new Date())}`; renderInsights(data.records); renderTrend(data); renderMix(data.totals); renderRooms(data.records.rooms); if (selectedRoom) selectedRoom = data.records.rooms.find(room => room.id === selectedRoom.id) || null; renderSelectedRoom(); dashboard.classList.remove('admin-loading'); } catch (error) { if (thisRequest !== requestNumber) return; dashboard.classList.remove('admin-loading'); showError(error.code === 'permission-denied' ? 'Firestore denied the metrics query. Deploy the updated rules and confirm this Google account is allowlisted.' : error.message || 'Could not load metrics. Please try again.'); rangeLabel.textContent = ''; } }

$('#theme-toggle').addEventListener('click', () => { document.documentElement.classList.toggle('dark'); localStorage.setItem('loopflow_theme', document.documentElement.classList.contains('dark') ? 'dark' : 'light'); window.lucide?.createIcons(); });
signInButton.addEventListener('click', async () => { if (!adminAuth) return; signInButton.disabled = true; statusMessage.textContent = 'Opening Google sign-in…'; const provider = new GoogleAuthProvider(); provider.setCustomParameters({ prompt: 'select_account' }); try { await signInWithPopup(adminAuth, provider); } catch (error) { if (error.code === 'auth/popup-blocked') { statusMessage.textContent = 'Popup blocked. Continuing with Google redirect…'; try { await signInWithRedirect(adminAuth, provider); return; } catch (redirectError) { statusMessage.textContent = `Google sign-in failed: ${redirectError.message || 'Redirect sign-in was blocked.'}`; } } else if (error.code !== 'auth/popup-closed-by-user' && error.code !== 'auth/cancelled-popup-request') statusMessage.textContent = `Google sign-in failed: ${error.message || 'Please try again.'}`; } finally { signInButton.disabled = false; } });
$('#google-signout').addEventListener('click', () => signOut(adminAuth)); $('#admin-refresh').addEventListener('click', refreshMetrics); $('#admin-load-more').addEventListener('click', () => { roomDisplayCount += 10; renderRooms(currentRooms); });
document.querySelectorAll('[data-admin-tab]').forEach(button => button.addEventListener('click', () => setAdminTab(button.dataset.adminTab)));
$('#admin-recent-rooms').addEventListener('click', async event => { const button = event.target.closest('button[data-action]'); if (!button) return; const room = currentRooms.find(item => item.id === button.dataset.roomId); if (!room) return; selectedRoom = room; renderSelectedRoom(); $('#admin-management-status').textContent = `Room ${room.id} selected`; if (button.dataset.action === 'expire') { try { await expireRoom(room); await refreshMetrics(); } catch (error) { showError(error.message || 'Could not expire this room.'); } } if (button.dataset.action === 'delete') { try { await deleteRoomData(room); } catch (error) { showError(error.message || 'Could not delete this room data.'); } } });
$('#admin-selected-room').addEventListener('click', async event => { const button = event.target.closest('button[data-manage]'); if (!button || !selectedRoom) return; try { if (button.dataset.manage === 'expire') { await expireRoom(selectedRoom); await refreshMetrics(); } if (button.dataset.manage === 'delete') await deleteRoomData(selectedRoom); } catch (error) { showError(error.message || 'The room management action failed.'); } });
periodButtons.forEach(button => button.addEventListener('click', () => { if (button.dataset.period !== activePeriod || customRange) { setPeriod(button.dataset.period); roomDisplayCount = 10; refreshMetrics(); } })); $('#admin-custom-range').addEventListener('submit', event => { event.preventDefault(); const from = $('#admin-from').value; const to = $('#admin-to').value; if (!from || !to || from > to) { showError('Choose a valid UTC date range.'); return; } customRange = { from, to }; roomDisplayCount = 10; periodButtons.forEach(button => button.setAttribute('aria-pressed', 'false')); refreshMetrics(); });
if (firebaseReady) { const adminApp = initializeApp(firebaseConfig, 'loopflow-admin'); adminAuth = getAuth(adminApp); firestoreDb = getFirestore(adminApp); getRedirectResult(adminAuth).then(() => onAuthStateChanged(adminAuth, async user => { if (!user) { dashboard.hidden = true; signInPanel.hidden = false; signInButton.hidden = false; return; } statusMessage.textContent = 'Checking admin access…'; signInButton.hidden = true; $('#admin-email').textContent = user.email || ''; await refreshMetrics(); if (adminAuth.currentUser?.uid !== user.uid) return; signInPanel.hidden = true; dashboard.hidden = false; })).catch(error => { statusMessage.textContent = `Google sign-in failed: ${error.message || 'Please try again.'}`; }); } else { signInButton.disabled = true; statusMessage.textContent = 'Firebase is not configured for this deployment.'; }
window.lucide?.createIcons();
