import { collection, limit, onSnapshot, orderBy, query } from 'https://www.gstatic.com/firebasejs/11.3.0/firebase-firestore.js';
import { asDate } from './admin-report.js';

const list = document.querySelector('#inbox-requests');
const status = document.querySelector('#inbox-status');
const more = document.querySelector('#inbox-more');
const template = document.querySelector('#inbox-item');
const items = new Map();
const pageSize = 20;
let unsubscribe;
let session = 0;

const formatTime = value => asDate(value)?.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

function createItem(id, data, user) {
  const item = template.content.firstElementChild.cloneNode(true);
  item.querySelector('.inbox-topic').textContent = data.topic;
  item.querySelector('.inbox-email').textContent = data.email;
  item.querySelector('time').textContent = formatTime(data.createdAt);
  item.querySelector('.inbox-message').textContent = data.message;
  const form = item.querySelector('form');
  const input = form.querySelector('textarea');
  const button = form.querySelector('button');
  const confirmSent = form.querySelector('.inbox-confirm');
  const feedback = item.querySelector('.inbox-feedback');
  input.addEventListener('input', () => input.setCustomValidity(''));
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (button.disabled || form.hidden) return;
    const reply = input.value.trim();
    if (!reply) {
      input.setCustomValidity('Enter a reply.');
      input.reportValidity();
      return;
    }
    const payload = { id, reply };
    if (!confirmSent.hidden) {
      const confirmed = event.submitter === confirmSent;
      const warning = confirmed
        ? 'Have you verified this reply in Gmail’s Sent folder? This marks it sent without emailing again.'
        : 'Only retry if you checked Gmail’s Sent folder and the reply is missing. Send it again?';
      if (!window.confirm(warning)) return;
      payload.action = confirmed ? 'confirm' : 'retry';
      payload.previousAttempt = Number(form.dataset.attempt) || null;
    }
    button.disabled = confirmSent.disabled = input.disabled = true;
    feedback.textContent = payload.action === 'confirm' ? 'Updating status…' : 'Sending email…';
    try {
      const token = await user.getIdToken();
      if (!item.isConnected) return;
      const response = await fetch('/api/contact-reply', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(62000)
      });
      const result = await response.json();
      if (form.hidden) return;
      if (response.ok && result.sent) {
        feedback.textContent = 'Email sent.';
        button.hidden = confirmSent.hidden = true;
        input.readOnly = true;
      } else {
        feedback.textContent = result.error || 'Could not send the email. Try again.';
      }
    } catch {
      if (!form.hidden) feedback.textContent = 'Could not confirm sending. Check Gmail’s Sent folder before retrying.';
    } finally {
      input.disabled = button.disabled = confirmSent.disabled = false;
    }
  });
  return item;
}

function updateItem(item, data) {
  const sent = item.querySelector('.inbox-sent');
  const form = item.querySelector('form');
  form.hidden = Boolean(data.emailId);
  sent.hidden = !form.hidden;
  const uncertain = data.reply && data.attemptedAt !== null;
  item.querySelector('.inbox-state').textContent = data.emailId ? 'Replied' : uncertain ? 'Unconfirmed' : data.reply ? 'Failed' : 'New';
  if (data.emailId) {
    sent.querySelector('strong').textContent = 'Reply sent · ' + formatTime(data.repliedAt);
    sent.querySelector('p').textContent = data.reply;
    item.querySelector('.inbox-feedback').textContent = '';
    form.reset();
  } else if (data.reply) {
    const input = form.querySelector('textarea');
    input.value = data.reply;
    input.readOnly = true;
    form.querySelector('button').textContent = 'Retry saved reply';
    form.querySelector('.inbox-confirm').hidden = !uncertain;
    form.dataset.attempt = asDate(data.attemptedAt)?.getTime() || '';
  }
}

export function resetInbox() {
  session++;
  unsubscribe?.();
  unsubscribe = null;
  items.clear();
  list.replaceChildren();
  status.textContent = '';
  more.hidden = true;
  more.onclick = null;
}

export function openInbox(db, user, onAccessDenied) {
  if (unsubscribe || !user) return;
  let count = pageSize;
  function listen() {
    unsubscribe?.();
    const current = ++session;
    status.textContent = 'Loading messages…';
    more.hidden = true;
    const requests = query(collection(db, 'contactRequests'), orderBy('createdAt', 'desc'), limit(count + 1));
    unsubscribe = onSnapshot(requests, { includeMetadataChanges: true }, snapshot => {
      if (current !== session) return;
      if (snapshot.metadata.fromCache) {
        status.textContent = 'Waiting for a connection…';
        return;
      }
      // Keep existing forms mounted so live updates preserve focus and drafts.
      const docs = snapshot.docs.slice(0, count);
      const visible = new Set(docs.map(doc => doc.id));
      for (const [id, item] of items) {
        if (!visible.has(id) && !item.open) {
          item.remove();
          items.delete(id);
        }
      }
      docs.forEach((doc, index) => {
        const data = doc.data();
        if (!items.has(doc.id)) items.set(doc.id, createItem(doc.id, data, user));
        const item = items.get(doc.id);
        updateItem(item, data);
        if (list.children[index] !== item) list.insertBefore(item, list.children[index] || null);
      });
      window.lucide?.createIcons();
      status.textContent = docs.length ? 'Newest first · Local time' : 'No messages yet.';
      more.hidden = snapshot.docs.length <= count;
      more.textContent = 'Load older messages';
    }, error => {
      if (current !== session) return;
      resetInbox();
      if (error.code === 'permission-denied' && onAccessDenied) {
        onAccessDenied();
        return;
      }
      status.textContent = error.code === 'permission-denied'
        ? 'Use an authorized Google account to read messages.' : 'Could not load messages.';
      more.textContent = 'Try again';
      more.hidden = false;
      more.onclick = () => openInbox(db, user);
    });
  }
  more.onclick = () => {
    count += pageSize;
    listen();
  };
  listen();
}
