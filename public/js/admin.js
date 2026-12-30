import { initializeApp } from '../vendor/firebase.js';
import { getAuth, GoogleAuthProvider, getRedirectResult, onAuthStateChanged, signInWithPopup, signInWithRedirect, signOut } from '../vendor/firebase.js';
import { collection, doc, getDocs, getFirestore, query, Timestamp, updateDoc, where } from '../vendor/firebase.js';
import { firebaseConfig, firebaseReady } from './firebase.js';
import { purgeRoom, maintainRecords } from './purge.js';
import { renderCharts, selectedPeriod } from './admin-charts.js';
import { openInbox, resetInbox } from './admin-inbox.js';
import { asDate, fileBytes, formatBytes, summarizeRooms, roomState, filterRooms } from './admin-report.js';

const $ = selector => document.querySelector(selector);
const signInPanel = $('#admin-signin');
const statusMessage = $('#admin-status');
const signInButton = $('#google-signin');
const dashboard = $('#admin-dashboard');
const accessDeniedDialog = $('#admin-access-denied');
const errorMessage = $('#admin-error');
const rangeLabel = $('#admin-range');
const periodButtons = [...document.querySelectorAll('[data-period]')];
const metricFields = ['users', 'filesTransferred', 'messagesExchanged', 'roomsCreated'];
// Mirror the Firestore admin allowlist for immediate UI feedback; Firestore rules enforce access.
const adminEmails = new Set(['harshal6805@gmail.com', 'neonone739@gmail.com']);
const periodDays = { today: 1, week: 7, month: 30, year: 365 };
const tabs = [...document.querySelectorAll('[data-admin-tab]')];
const calendar = $('#admin-calendar');
const account = $('#admin-account');
const dialog = $('#admin-management-panel');
const roomStatus = $('#admin-management-status');
const roomSearch = $('#room-search');
const roomFilter = $('#room-filter');
const roomSort = $('#room-sort');
const freshness = $('#report-freshness');
const fromInput = $('#admin-from');
const toInput = $('#admin-to');
const refreshButton = $('#admin-refresh');
const localZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
const localTime = new Intl.DateTimeFormat('en-GB', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
const utcDate = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
const pageSize = 10;
let activePeriod = 'today';
let customRange = null;
let requestNumber = 0;
let adminAuth;
let firestoreDb;
let currentRooms = [];
let selectedRoom = null;
let roomDisplayCount = pageSize;
let roomSlice = null;
let expiryTimer;

let panelResize;
function setAdminTab(tab) {
  const animate = !dashboard.hidden && tab.getAttribute('aria-selected') !== 'true' &&
    dashboard.animate && !matchMedia('(prefers-reduced-motion: reduce)').matches;
  const previousHeight = animate && dashboard.getBoundingClientRect().height;
  panelResize?.cancel();
  for (const button of tabs) {
    const selected = button === tab;
    button.setAttribute('aria-selected', String(selected));
    button.tabIndex = selected ? 0 : -1;
    document.getElementById(button.getAttribute('aria-controls')).hidden = !selected;
  }
  const inbox = tab.dataset.adminTab === 'inbox';
  $('#report-controls').hidden = inbox;
  if (inbox) openInbox(firestoreDb, adminAuth.currentUser, showAccessDenied);
  else $('#report-title').innerHTML = tab.dataset.adminTab === 'rooms' ? 'Room <em>logs</em>' : 'Usage <em>overview</em>';
  if (animate) {
    const height = dashboard.getBoundingClientRect().height;
    if (height !== previousHeight) {
      panelResize = dashboard.animate([
        { height: previousHeight + 'px', overflow: 'clip' },
        { height: height + 'px', overflow: 'clip' }
      ], { duration: 180, easing: 'ease-out' });
    }
  }
}

tabs.forEach((tab, index) => {
  tab.addEventListener('click', () => setAdminTab(tab));
  tab.addEventListener('keydown', event => {
    const next = { ArrowLeft: (index + tabs.length - 1) % tabs.length,
      ArrowRight: (index + 1) % tabs.length, Home: 0, End: tabs.length - 1 }[event.key];
    if (!Number.isInteger(next)) return;
    event.preventDefault();
    tabs[next].focus();
    setAdminTab(tabs[next]);
  });
});

for (const popup of [calendar, account]) {
  document.addEventListener('click', event => {
    if (!popup.contains(event.target)) popup.open = false;
  });
  popup.addEventListener('keydown', event => {
    if (event.key !== 'Escape') return;
    popup.open = false;
    popup.querySelector('summary').focus();
  });
}

function showError(message) {
  errorMessage.textContent = message;
  errorMessage.hidden = false;
}

function showAccessDenied() {
  ++requestNumber;
  resetInbox();
  resetReport();
  dashboard.hidden = account.hidden = $('#admin-tabs').hidden = true;
  dashboard.removeAttribute('aria-busy');
  $('#rooms').inert = false;
  refreshButton.disabled = false;
  if (!accessDeniedDialog.open) accessDeniedDialog.showModal();
}

function isAdminAccount(user) {
  return user.emailVerified
    && user.providerData.some(provider => provider.providerId === 'google.com')
    && adminEmails.has(user.email?.toLowerCase());
}

function formatDate(value) {
  const date = asDate(value);
  return date ? localTime.format(date) : '—';
}

function durationLabel(created, expires) {
  const start = asDate(created);
  const end = asDate(expires);
  if (!start || !end || end < start) return '—';
  const minutes = Math.round((end - start) / 60000);
  return minutes >= 60 ? `${Math.floor(minutes / 60)}h${minutes % 60 ? ` ${minutes % 60}m` : ''}` : `${minutes}m`;
}

function dateKey(date) { return date.toISOString().slice(0, 10); }

function reportRange() {
  if (customRange) {
    return {
      start: new Date(customRange.from + 'T00:00:00.000Z'),
      end: new Date(customRange.to + 'T23:59:59.999Z')
    };
  }
  const end = new Date();
  const start = new Date(end);
  start.setUTCHours(0, 0, 0, 0);
  start.setUTCDate(start.getUTCDate() - periodDays[activePeriod] + 1);
  return { start, end };
}

function updateRange({ start, end }) {
  fromInput.max = toInput.max = dateKey(new Date());
  fromInput.value = dateKey(start);
  toInput.value = dateKey(end);
  toInput.min = fromInput.value;
  for (const button of periodButtons) {
    button.setAttribute('aria-pressed', String(!customRange && button.dataset.period === activePeriod));
  }
  const dates = utcDate.formatRange ? utcDate.formatRange(start, end)
    : [...new Set([utcDate.format(start), utcDate.format(end)])].join(' – ');
  rangeLabel.textContent = dates + ' UTC';
}

function range(field, start, end) { return [where(field, '>=', Timestamp.fromDate(start)), where(field, '<=', Timestamp.fromDate(end))]; }

async function loadMetrics({ start, end }) {
  const roomsQuery = query(collection(firestoreDb, 'sessions'), ...range('createdAt', start, end));
  const usersQuery = query(collection(firestoreDb, 'analyticsUsers'), ...range('firstSeenAt', start, end));
  const eventQuery = query(collection(firestoreDb, 'usageEvents'), ...range('createdAt', start, end));
  const [usersSnapshot, roomsSnapshot, events] = await Promise.all([getDocs(usersQuery), getDocs(roomsQuery), getDocs(eventQuery)]);
  const userIds = new Set(usersSnapshot.docs.map(user => user.id));
  roomsSnapshot.docs.forEach(room => { if (room.data().ownerId) userIds.add(room.data().ownerId); });
  const roomData = roomsSnapshot.docs.map(room => ({ ...room.data(), id: room.id }));
  const records = {
    users: usersSnapshot.docs.map(user => ({ id: user.id, firstSeenAt: user.get('firstSeenAt') })),
    rooms: roomData, messages: [], files: []
  };
  for (const item of events.docs) {
    const { kind, sessionId: roomId, createdAt, fileSize } = item.data();
    if (kind === 'text') records.messages.push({ roomId, createdAt });
    if (kind === 'file') records.files.push({ roomId, uploadedAt: createdAt, fileSize: fileBytes(fileSize) });
  }
  const totals = {
    users: userIds.size, roomsCreated: roomData.length,
    filesTransferred: records.files.length, messagesExchanged: records.messages.length
  };
  return { totals, records, start, end };
}

function renderInsights(records) {
  const durations = records.rooms.map(room => Math.max(0, (asDate(room.expiresAt) - asDate(room.createdAt)) / 60000)).filter(Number.isFinite);
  const averageDuration = durations.length ? durations.reduce((sum, value) => sum + value, 0) / durations.length : 0;
  const fileVolume = records.files.reduce((sum, file) => sum + file.fileSize, 0);
  const formatDuration = minutes => minutes >= 60 ? `${(minutes / 60).toFixed(1)}h` : `${Math.round(minutes)}m`;
  $('[data-insight="avgRoomDuration"]').textContent = durations.length ? formatDuration(averageDuration) : '—';
  $('[data-insight="messagesPerRoom"]').textContent = records.rooms.length ? (records.messages.length / records.rooms.length).toFixed(1) : '0';
  $('[data-insight="filesPerRoom"]').textContent = records.rooms.length ? (records.files.length / records.rooms.length).toFixed(1) : '0';
  $('[data-insight="fileVolume"]').textContent = formatBytes(fileVolume);
}

function element(tag, text, className) {
  const item = document.createElement(tag);
  item.textContent = text;
  if (className) item.className = className;
  return item;
}

function statusLabel(state) {
  if (state === 'expired') return 'Expired';
  if (state === 'active') return 'Active';
  return state === 'deleted' ? 'Deleted' : 'Unknown';
}

function renderRooms() {
  const now = Date.now();
  const search = roomSearch.value;
  const status = roomFilter.value;
  const sort = roomSort.value;
  const matches = filterRooms(currentRooms, { search, status, sort, slice: roomSlice }, now);
  $('#reset-room-filters').hidden = !search && !status && !roomSlice && sort === 'newest';
  $('#room-slice').hidden = !roomSlice;
  $('#clear-slice span').textContent = roomSlice ? 'Created ' + roomSlice.period + ' UTC' : '';
  const visible = matches.slice(0, roomDisplayCount);
  const body = $('#admin-recent-rooms');
  body.replaceChildren();
  for (const room of visible) {
    const row = body.insertRow();
    const state = roomState(room, now);
    const id = row.insertCell();
    const shortId = room.id.replace(/^legacy-/, '').slice(0, 8);
    id.textContent = shortId;
    if (['messages', 'files', 'bytes'].includes(sort)) {
      const noun = room[sort] === 1 ? sort.slice(0, -1) : sort;
      const summary = sort === 'bytes' ? formatBytes(room.bytes) : `${room[sort].toLocaleString()} ${noun}`;
      id.append(element('small', summary));
    }
    row.insertCell().append(element('span', statusLabel(state), 'room-status ' + statusLabel(state).toLowerCase()));
    row.insertCell().textContent = formatDate(room.createdAt);
    row.insertCell().textContent = formatDate(room.expiresAt);
    row.insertCell().textContent = durationLabel(room.createdAt, room.expiresAt);
    row.insertCell().textContent = state === 'active' ? Number(room.activeUsers || 0) : 0;
    row.append(element('td', room.ownerId ? String(room.ownerId).slice(0, 8) + '…' : '—', 'room-owner'));
    const open = element('button', 'Open');
    open.type = 'button';
    open.dataset.action = 'select';
    open.setAttribute('aria-label', 'Open session ' + shortId);
    open.addEventListener('click', () => openRoom(room));
    row.insertCell().append(open);
  }
  const empty = $('#admin-rooms-empty');
  empty.hidden = !!matches.length;
  empty.textContent = currentRooms.length ? 'No matching rooms.' : 'No rooms in this period.';
  $('#room-count').textContent = `${visible.length} of ${matches.length} room${matches.length === 1 ? '' : 's'}`;
  $('#admin-load-more').hidden = visible.length >= matches.length;
}

function renderRoomDetails(room) {
  const state = roomState(room);
  const fields = [
    ['Status', statusLabel(state)], ['Created (local)', formatDate(room.createdAt)],
    ['Expires (local)', formatDate(room.expiresAt)], ['Duration', durationLabel(room.createdAt, room.expiresAt)],
    ['Active users', state === 'active' ? Number(room.activeUsers || 0) : 0], ['Owner ID', room.ownerId || '—']
  ];
  $('#admin-selected-room').replaceChildren(...fields.map(([label, value]) => {
    const field = document.createElement('div');
    field.append(element('dt', label), element('dd', value));
    return field;
  }));
  $('#room-messages').textContent = room.messages.toLocaleString();
  $('#room-files').textContent = room.files.toLocaleString();
  $('#room-volume').textContent = formatBytes(room.bytes);
  $('[data-manage="delete"]').disabled = state === 'active' || room.id.startsWith('legacy-') || dialog.hasAttribute('aria-busy');
  $('[data-manage="expire"]').disabled = state !== 'active' || dialog.hasAttribute('aria-busy');
}

function openRoom(room) {
  selectedRoom = room;
  $('#room-title').textContent = 'Session ID ' + room.id;
  $('#copy-room span').textContent = '';
  roomStatus.textContent = '';
  renderRoomDetails(room);
  dialog.showModal();
}

$('#copy-room').addEventListener('click', async () => {
  const room = selectedRoom;
  if (!room) return;
  try {
    await navigator.clipboard.writeText(room.id);
    if (room === selectedRoom) $('#copy-room span').textContent = 'Copied';
  } catch {
    if (room === selectedRoom) roomStatus.textContent = 'Copy unavailable. Select the session ID above.';
  }
});

$('#room-close').addEventListener('click', () => dialog.close());
dialog.addEventListener('close', () => { selectedRoom = null; });
$('#admin-load-more').addEventListener('click', () => {
  roomDisplayCount += pageSize;
  renderRooms();
});
for (const input of [roomSearch, roomFilter, roomSort]) {
  input.addEventListener('input', () => {
    roomDisplayCount = pageSize;
    renderRooms();
  });
}

function resetRoomFilters(slice = null) {
  roomSlice = slice;
  roomDisplayCount = pageSize;
  roomSearch.value = roomFilter.value = '';
  roomSort.value = 'newest';
  renderRooms();
}

$('#trend-rooms').addEventListener('click', () => {
  const point = selectedPeriod();
  if (!point?.rooms) return;
  resetRoomFilters(point);
  setAdminTab($('#tab-rooms'));
  $('#tab-rooms').focus();
});
$('#clear-slice').addEventListener('click', () => {
  roomSlice = null;
  roomDisplayCount = pageSize;
  renderRooms();
  roomSearch.focus();
});
$('#reset-room-filters').addEventListener('click', () => {
  resetRoomFilters();
  roomSearch.focus();
});

document.addEventListener('keydown', event => {
  if (event.defaultPrevented || dashboard.hidden || dialog.open || event.altKey || event.ctrlKey || event.metaKey) return;
  if (event.key !== '/' || event.target.matches('input, select, textarea, [contenteditable]')) return;
  event.preventDefault();
  calendar.open = account.open = false;
  setAdminTab($('#tab-rooms'));
  roomSearch.focus();
  roomSearch.select();
});

// Keep expiry accurate while the admin tab stays open, without polling Firestore.
function scheduleExpiry() {
  clearTimeout(expiryTimer);
  const now = Date.now();
  let next = Infinity;
  for (const room of currentRooms) {
    if (room.status !== 'active') continue;
    const expires = asDate(room.expiresAt)?.getTime();
    if (expires > now) next = Math.min(next, expires);
  }
  if (!Number.isFinite(next)) return;
  expiryTimer = setTimeout(updateRoomStates, Math.min(next - now + 1, 2147483647));
}

function updateRoomStates() {
  renderRooms();
  if (dialog.open && selectedRoom) renderRoomDetails(selectedRoom);
  scheduleExpiry();
}

document.addEventListener('visibilitychange', () => {
  if (!document.hidden && currentRooms.length) updateRoomStates();
});

const manageButtons = dialog.querySelectorAll('[data-manage]');
async function manageRoom(action) {
  const room = selectedRoom;
  if (!room) return;
  const expire = action === 'expire';
  if (expire !== (roomState(room) === 'active')) return;
  const warning = expire ? 'End access for both participants? Usage totals will remain.'
    : 'Permanently delete all encrypted messages and files in this closed room? Usage totals will remain.';
  if (!window.confirm(warning)) return;
  const feedback = $('#admin-feedback');
  const user = adminAuth.currentUser;
  dialog.setAttribute('aria-busy', 'true');
  for (const button of manageButtons) button.disabled = true;
  $('#room-close').disabled = true;
  roomStatus.textContent = expire ? 'Expiring room...' : 'Deleting content...';
  try {
    if (expire) await updateDoc(doc(firestoreDb, 'sessions', room.id), { status: 'expired', activeUsers: 0, guestId: null });
    else await purgeRoom(firestoreDb, room.id);
  } catch (error) {
    roomStatus.textContent = error.message || 'Room update failed. Refresh and try again.';
    return;
  } finally {
    dialog.removeAttribute('aria-busy');
    $('#room-close').disabled = false;
    if (adminAuth.currentUser === user && selectedRoom === room) renderRoomDetails(room);
  }
  if (adminAuth.currentUser !== user) return;
  dialog.close();
  feedback.textContent = expire ? 'Room expired.' : 'Encrypted content deleted.';
  feedback.hidden = false;
  await refreshMetrics();
}

dialog.addEventListener('cancel', event => {
  if (dialog.hasAttribute('aria-busy')) event.preventDefault();
});
for (const button of manageButtons) {
  button.addEventListener('click', () => manageRoom(button.dataset.manage));
}

function resetReport() {
  clearTimeout(expiryTimer);
  currentRooms = [];
  roomSlice = null;
  $('#room-slice').hidden = $('#reset-room-filters').hidden = true;
  $('#clear-slice span').textContent = '';
  freshness.textContent = '';
  dialog.close();
  $('#room-title').textContent = 'Room details';
  roomStatus.textContent = '';
  $('#admin-selected-room').replaceChildren();
  for (const field of document.querySelectorAll('.room-activity dd')) field.textContent = '';
  $('#admin-recent-rooms').replaceChildren();
  $('#room-count').textContent = '';
  $('#admin-load-more').hidden = $('#admin-rooms-empty').hidden = true;
  for (const field of document.querySelectorAll('[data-metric], [data-insight]')) field.textContent = '—';
  renderCharts(null);
}

async function refreshMetrics() {
  if (!firestoreDb || !adminAuth.currentUser) return;
  const thisRequest = ++requestNumber;
  const dates = reportRange();
  updateRange(dates);
  errorMessage.hidden = true;
  freshness.textContent = 'Updating…';
  dashboard.setAttribute('aria-busy', 'true');
  $('#rooms').inert = true;
  refreshButton.disabled = true;
  try {
    const data = await loadMetrics(dates);
    if (thisRequest !== requestNumber) return;
    for (const metric of metricFields) {
      $(`[data-metric="${metric}"]`).textContent = data.totals[metric].toLocaleString();
    }
    currentRooms = summarizeRooms(data.records);
    if (roomSlice && (roomSlice.until <= dates.start || roomSlice.from > dates.end)) roomSlice = null;
    renderInsights(data.records);
    updateRoomStates();
    renderCharts(data);
    const time = new Date().toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
    freshness.textContent = 'Updated ' + time + ' local';
  } catch (error) {
    if (thisRequest !== requestNumber) return;
    resetReport();
    if (error.code === 'permission-denied') showAccessDenied();
    else showError(error.message || 'Unable to load activity. Try refreshing.');
  } finally {
    if (thisRequest === requestNumber) {
      dashboard.removeAttribute('aria-busy');
      $('#rooms').inert = false;
      refreshButton.disabled = false;
    }
  }
}

function changePeriod(period, custom = null) {
  customRange = custom;
  activePeriod = period;
  roomDisplayCount = pageSize;
  $('#admin-feedback').hidden = true;
  resetReport();
  refreshMetrics();
}

for (const button of periodButtons) {
  button.addEventListener('click', () => {
    if (button.dataset.period !== activePeriod) changePeriod(button.dataset.period);
  });
}
calendar.addEventListener('toggle', () => {
  if (calendar.open) updateRange(reportRange());
});
fromInput.addEventListener('input', () => { toInput.min = fromInput.value; });
$('#admin-custom-range').addEventListener('submit', event => {
  event.preventDefault();
  const from = fromInput.value;
  const to = toInput.value;
  if (!from || !to || from > to || to > dateKey(new Date())) return;
  calendar.open = false;
  calendar.querySelector('summary').focus();
  changePeriod('custom', { from, to });
});
refreshButton.addEventListener('click', () => {
  $('#admin-feedback').hidden = true;
  refreshMetrics();
});
$('#room-zone').textContent = 'Local time · ' + localZone;

const themeButton = $('#theme-toggle');
function updateTheme() {
  const dark = document.documentElement.classList.contains('dark');
  themeButton.setAttribute('aria-pressed', String(dark));
  $('meta[name="theme-color"]').content = getComputedStyle(document.documentElement).getPropertyValue('--bg').trim();
}
themeButton.addEventListener('click', () => {
  const dark = document.documentElement.classList.toggle('dark');
  localStorage.setItem('loopflow_theme', dark ? 'dark' : 'light');
  updateTheme();
});
updateTheme();

const signInHint = statusMessage.textContent;
signInButton.addEventListener('click', async () => {
  if (!adminAuth) return;
  signInButton.disabled = true;
  statusMessage.textContent = 'Opening Google sign-in…';
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });
  try {
    await signInWithPopup(adminAuth, provider);
  } catch (error) {
    if (error.code === 'auth/popup-blocked') {
      statusMessage.textContent = 'Continuing with Google…';
      try {
        await signInWithRedirect(adminAuth, provider);
      } catch (redirectError) {
        statusMessage.textContent = redirectError.message || 'Redirect sign-in was blocked.';
      }
    } else if (['auth/popup-closed-by-user', 'auth/cancelled-popup-request'].includes(error.code)) {
      statusMessage.textContent = signInHint;
    } else {
      statusMessage.textContent = error.message || 'Google sign-in failed.';
    }
  } finally {
    signInButton.disabled = false;
  }
});

$('#google-signout').addEventListener('click', async () => {
  account.open = false;
  try { await signOut(adminAuth); }
  catch { showError('Sign out failed. Please try again.'); }
});

accessDeniedDialog.addEventListener('cancel', event => event.preventDefault());

function handleSession(user) {
  ++requestNumber;
  accessDeniedDialog.close();
  resetInbox();
  account.open = calendar.open = false;
  resetReport();
  resetRoomFilters();
  setAdminTab(tabs[0]);
  $('#admin-feedback').hidden = errorMessage.hidden = true;
  $('#admin-email').textContent = user?.email || '';
  $('#admin-avatar').textContent = user ? (user.displayName || user.email || 'A')[0].toUpperCase() : '';
  const canViewAdmin = user && isAdminAccount(user);
  dashboard.hidden = account.hidden = $('#admin-tabs').hidden = !canViewAdmin;
  signInPanel.hidden = !!user;
  signInButton.disabled = false;
  statusMessage.textContent = signInHint;
  if (canViewAdmin) {
    refreshMetrics();
    maintainRecords(firestoreDb).catch(() => showError('Some expired records could not be removed. Retry on next sign-in.'));
  }
  else if (user) showAccessDenied();
}

if (firebaseReady) {
  const adminApp = initializeApp(firebaseConfig, 'loopflow-admin');
  adminAuth = getAuth(adminApp);
  firestoreDb = getFirestore(adminApp);
  getRedirectResult(adminAuth).then(() => onAuthStateChanged(adminAuth, handleSession))
    .catch(error => {
      onAuthStateChanged(adminAuth, user => {
        handleSession(user);
        if (!user) statusMessage.textContent = error.message || 'Google sign-in failed.';
      });
    });
} else {
  statusMessage.textContent = 'Firebase is not configured for this deployment.';
}

window.lucide?.createIcons();
