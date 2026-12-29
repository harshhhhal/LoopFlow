import { initializeApp } from 'https://www.gstatic.com/firebasejs/11.3.0/firebase-app.js';
import { getAuth, GoogleAuthProvider, getRedirectResult, onAuthStateChanged, signInWithPopup, signInWithRedirect, signOut } from 'https://www.gstatic.com/firebasejs/11.3.0/firebase-auth.js';
import { collection, collectionGroup, getCountFromServer, getFirestore, query, Timestamp, where } from 'https://www.gstatic.com/firebasejs/11.3.0/firebase-firestore.js';
import { firebaseConfig, firebaseReady } from './firebase.js';

const signInPanel = document.querySelector('#admin-signin');
const statusMessage = document.querySelector('#admin-status');
const signInButton = document.querySelector('#google-signin');
const dashboard = document.querySelector('#admin-dashboard');
const errorMessage = document.querySelector('#admin-error');
const rangeLabel = document.querySelector('#admin-range');
const periodButtons = [...document.querySelectorAll('[data-period]')];
const metricFields = ['users', 'filesTransferred', 'messagesExchanged', 'roomsCreated'];
const periodLabels = {
  today: 'Today',
  week: 'Last 7 days',
  month: 'Last 30 days',
  year: 'Last 365 days'
};
const periodDays = { today: 1, week: 7, month: 30, year: 365 };
const adminEmails = new Set([
  'harshal6805@gmail.com',
  'neonone739@gmail.com'
]);

let activePeriod = 'today';
let requestNumber = 0;
let adminAuth;
let firestoreDb;

function showError(message) {
  errorMessage.textContent = message;
  errorMessage.hidden = false;
}

function setPeriod(period) {
  activePeriod = period;
  periodButtons.forEach(button => {
    button.setAttribute('aria-pressed', String(button.dataset.period === period));
  });
}

function isAuthorizedAdmin(user) {
  return user.emailVerified
    && adminEmails.has(String(user.email || '').toLowerCase())
    && user.providerData.some(provider => provider.providerId === 'google.com');
}

async function loadMetrics(period) {
  const days = periodDays[period];
  const now = new Date();
  const today = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const start = new Date(today.getTime() - (days - 1) * 24 * 60 * 60 * 1000);
  const startTime = Timestamp.fromDate(start);
  const endTime = Timestamp.fromDate(now);
  const range = field => [
    where(field, '>=', startTime),
    where(field, '<=', endTime)
  ];

  const queries = [
    query(collection(firestoreDb, 'analyticsUsers'), ...range('firstSeenAt')),
    query(collection(firestoreDb, 'rooms'), ...range('createdAt')),
    query(collectionGroup(firestoreDb, 'files'), ...range('uploadedAt')),
    query(collectionGroup(firestoreDb, 'messages'), where('type', '==', 'text'), ...range('createdAt'))
  ];
  const counts = await Promise.all(queries.map(item => getCountFromServer(item)));

  return {
    totals: {
      users: counts[0].data().count,
      roomsCreated: counts[1].data().count,
      filesTransferred: counts[2].data().count,
      messagesExchanged: counts[3].data().count
    },
    startDay: start.toISOString().slice(0, 10),
    endDay: today.toISOString().slice(0, 10)
  };
}

async function refreshMetrics() {
  if (!firestoreDb) return;
  const thisRequest = ++requestNumber;
  errorMessage.hidden = true;
  rangeLabel.textContent = `Loading ${periodLabels[activePeriod].toLowerCase()}…`;

  try {
    const data = await loadMetrics(activePeriod);
    if (thisRequest !== requestNumber) return;
    for (const metric of metricFields) {
      const value = Number(data.totals?.[metric]);
      document.querySelector(`[data-metric="${metric}"]`).textContent =
        Number.isSafeInteger(value) && value >= 0 ? value.toLocaleString() : '—';
    }
    rangeLabel.textContent = `${periodLabels[activePeriod]} · ${data.startDay} – ${data.endDay} (UTC)`;
  } catch (error) {
    if (thisRequest !== requestNumber) return;
    showError(error.code === 'permission-denied'
      ? 'Firestore denied the metrics query. Deploy the updated rules and confirm this Google account is allowlisted.'
      : error.message || 'Could not load metrics. Please try again.');
    rangeLabel.textContent = '';
  }
}

document.querySelector('#theme-toggle').addEventListener('click', () => {
  document.documentElement.classList.toggle('dark');
  localStorage.setItem('loopflow_theme', document.documentElement.classList.contains('dark') ? 'dark' : 'light');
  window.lucide?.createIcons();
});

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
      statusMessage.textContent = 'Popup blocked. Continuing with Google redirect…';
      try {
        await signInWithRedirect(adminAuth, provider);
        return;
      } catch (redirectError) {
        statusMessage.textContent = `Google sign-in failed: ${redirectError.message || 'Redirect sign-in was blocked.'}`;
      }
      return;
    }
    if (error.code !== 'auth/popup-closed-by-user' && error.code !== 'auth/cancelled-popup-request') {
      statusMessage.textContent = `Google sign-in failed: ${error.message || 'Please try again.'}`;
    } else {
      statusMessage.textContent = 'Sign in with an authorized Google account to view usage metrics.';
    }
  } finally {
    signInButton.disabled = false;
  }
});

document.querySelector('#google-signout').addEventListener('click', () => signOut(adminAuth));
document.querySelector('#admin-refresh').addEventListener('click', refreshMetrics);
periodButtons.forEach(button => button.addEventListener('click', () => {
  if (button.dataset.period === activePeriod) return;
  setPeriod(button.dataset.period);
  refreshMetrics();
}));

if (firebaseReady) {
  const adminApp = initializeApp(firebaseConfig, 'loopflow-admin');
  adminAuth = getAuth(adminApp);
  firestoreDb = getFirestore(adminApp);
  getRedirectResult(adminAuth).then(() => {
    onAuthStateChanged(adminAuth, async user => {
      if (!user) {
        dashboard.hidden = true;
        signInPanel.hidden = false;
        signInButton.hidden = false;
        return;
      }
      if (!isAuthorizedAdmin(user)) {
        statusMessage.textContent = 'This Google account is not authorized to view the dashboard.';
        await signOut(adminAuth);
        return;
      }
      statusMessage.textContent = 'Checking admin access…';
      signInButton.hidden = true;
      document.querySelector('#admin-email').textContent = user.email || '';
      await refreshMetrics();
      if (adminAuth.currentUser?.uid !== user.uid) return;
      signInPanel.hidden = true;
      dashboard.hidden = false;
    });
  }).catch(error => {
    statusMessage.textContent = `Google sign-in failed: ${error.message || 'Please try again.'}`;
  });
} else {
  signInButton.disabled = true;
  statusMessage.textContent = 'Firebase is not configured for this deployment.';
}

window.lucide?.createIcons();
