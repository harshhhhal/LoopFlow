// Help sections also work as ordinary anchors without JavaScript.
const navigation = document.querySelector('.help-tabs');
const sectionTabs = Array.from(navigation.children);
navigation.setAttribute('role', 'tablist');
for (const tab of sectionTabs) {
  const section = document.querySelector(tab.hash);
  tab.id = 'tab-' + section.id;
  tab.setAttribute('role', 'tab');
  tab.setAttribute('aria-controls', section.id);
  section.setAttribute('role', 'tabpanel');
  section.setAttribute('aria-labelledby', tab.id);
  // Give keyboard users a stop inside panels that have no interactive content.
  if (!section.querySelector('a, button, summary, input')) section.querySelector('h2').tabIndex = 0;
}

const main = document.querySelector('.help-shell main');
let resize;
function showSection(moveFocus = false) {
  const active = sectionTabs.find(tab => tab.hash === location.hash) || sectionTabs[0];
  const animate = moveFocus && main.animate && !matchMedia('(prefers-reduced-motion: reduce)').matches;
  const previousHeight = animate && main.getBoundingClientRect().height;
  resize?.cancel();
  for (const tab of sectionTabs) {
    tab.setAttribute('aria-selected', String(tab === active));
    tab.tabIndex = tab === active ? 0 : -1;
    document.querySelector(tab.hash).hidden = tab !== active;
  }
  if (animate) {
    const height = main.getBoundingClientRect().height;
    if (height !== previousHeight) {
      resize = main.animate([
        { height: previousHeight + 'px', overflow: 'clip' },
        { height: height + 'px', overflow: 'clip' }
      ], { duration: 180, easing: 'ease-out' });
    }
  }
  if (moveFocus) active.focus({ preventScroll: true });
  window.scrollTo({ top: 0, behavior: animate ? 'smooth' : 'instant' });
}

navigation.addEventListener('keydown', event => {
  const index = sectionTabs.indexOf(event.target);
  const last = sectionTabs.length - 1;
  const next = { ArrowLeft: index === 0 ? last : index - 1, ArrowRight: index === last ? 0 : index + 1,
    Home: 0, End: last, ' ': index }[event.key];
  if (!Number.isInteger(next)) return;
  event.preventDefault();
  sectionTabs[next].click();
});

document.querySelector('.help-shell').addEventListener('click', event => {
  const link = event.target.closest('a[href^="#"]');
  if (!link || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  if (link.hash !== location.hash) history.pushState(null, '', link.hash);
  showSection(true);
});
window.addEventListener('hashchange', () => showSection(true));
showSection();

const form = document.querySelector('#contact-form');
const submit = form.querySelector('button');
const feedback = document.querySelector('#contact-status');
const success = document.querySelector('#contact-success');
const { email, message, topic } = form.elements;
topic.addEventListener('change', () => {
  message.placeholder = topic.value === 'Bug report'
    ? 'What happened? Include the steps to reproduce it, your device and browser.'
    : 'How can we help?';
});
for (const input of [email, message]) {
  input.addEventListener('input', () => input.setCustomValidity(''));
}
form.addEventListener('submit', async event => {
  event.preventDefault();
  if (submit.disabled) return;
  const data = { email: email.value.trim(), topic: topic.value, message: message.value.trim() };
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(data.email)) email.setCustomValidity('Enter a complete email address.');
  if (!data.message) message.setCustomValidity('Enter your message.');
  if (!form.reportValidity()) return;

  for (const control of form.elements) control.disabled = true;
  feedback.textContent = 'Sending…';
  try {
    const { submitContact } = await import('./contact.js');
    await submitContact(data);
    feedback.textContent = '';
    form.reset();
    message.placeholder = 'How can we help?';
    form.hidden = true;
    success.hidden = false;
    success.querySelector('p').textContent = 'Thanks for getting in touch. Look for our reply at ' + data.email + '.';
    success.querySelector('h3').focus();
  } catch (error) {
    feedback.textContent = error.code === 'contact-limit'
      ? 'Please wait a minute between messages.'
      : 'Couldn’t send your message. Check your connection and try again.';
  } finally {
    for (const control of form.elements) control.disabled = false;
  }
});
submit.disabled = false;
success.querySelector('button').addEventListener('click', () => {
  success.hidden = true;
  form.hidden = false;
  email.focus();
});
