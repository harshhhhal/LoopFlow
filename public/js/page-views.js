// Optional, independent of room reporting. Never send location, form values or Firebase IDs.
const preference = 'loopflow_page_views';
const visitor = 'loopflow_view_tab';
const toggle = document.querySelector('#share-page-views');
const page = document.body.classList.contains('chat-page') ? 'chat' : toggle ? 'help' : 'home';

function recordView() {
  if (location.protocol !== 'https:' || localStorage.getItem(preference) !== 'yes') return;
  let client = sessionStorage.getItem(visitor);
  if (!client) {
    client = crypto.randomUUID();
    sessionStorage.setItem(visitor, client);
  }
  fetch('/api/page-view', {
    method: 'POST', credentials: 'omit', referrerPolicy: 'no-referrer', keepalive: true,
    headers: { 'content-type': 'application/json' }, body: JSON.stringify({ page, client })
  }).catch(() => {});
}

if (toggle) {
  toggle.checked = localStorage.getItem(preference) === 'yes';
  toggle.addEventListener('change', () => {
    if (toggle.checked) {
      localStorage.setItem(preference, 'yes');
      recordView();
    } else {
      localStorage.removeItem(preference);
      sessionStorage.removeItem(visitor);
    }
  });
}
window.addEventListener('storage', event => {
  if (event.key === preference && event.newValue !== 'yes') {
    if (toggle) toggle.checked = false;
    sessionStorage.removeItem(visitor);
  }
});
recordView();
