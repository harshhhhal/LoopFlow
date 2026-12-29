import { initializeApp } from 'https://www.gstatic.com/firebasejs/11.3.0/firebase-app.js';
import { getAuth, GoogleAuthProvider, getRedirectResult, onAuthStateChanged, signInWithPopup, signInWithRedirect, signOut } from 'https://www.gstatic.com/firebasejs/11.3.0/firebase-auth.js';
import { getFunctions, httpsCallable } from 'https://www.gstatic.com/firebasejs/11.3.0/firebase-functions.js';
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

let activePeriod = 'today';
let requestNumber = 0;
let adminAuth;
let loadMetrics;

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

async function refreshMetrics() {
  if (!loadMetrics) return;
  const thisRequest = ++requestNumber;
  errorMessage.hidden = true;
  rangeLabel.textContent = `Loading ${periodLabels[activePeriod].toLowerCase()}…`;

  try {
    const { data } = await loadMetrics({ period: activePeriod });
    if (thisRequest !== requestNumber) return;
    for (const metric of metricFields) {
      const value = Number(data.totals?.[metric]);
      document.querySelector(`[data-metric="${metric}"]`).textContent =
        Number.isSafeInteger(value) && value >= 0 ? value.toLocaleString() : '—';
    }
    rangeLabel.textContent = `${periodLabels[activePeriod]} · ${data.startDay} – ${data.endDay} (UTC)`;
  } catch (error) {
    if (thisRequest !== requestNumber) return;
    if (error.code === 'functions/permission-denied' || error.code === 'functions/unauthenticated') {
      statusMessage.textContent = 'This Google account is not authorized to view the dashboard.';
      await signOut(adminAuth);
      return;
    }
    showError(error.message || 'Could not load metrics. Please try again.');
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
  loadMetrics = httpsCallable(getFunctions(adminApp), 'getAdminMetrics');
  getRedirectResult(adminAuth).then(() => {
    onAuthStateChanged(adminAuth, async user => {
      if (!user) {
        dashboard.hidden = true;
        signInPanel.hidden = false;
        signInButton.hidden = false;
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
