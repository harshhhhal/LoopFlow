// firebase emulators:exec --project demo-loopflow --only firestore "node --test tests/contact-emulator.test.mjs"
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import nodemailer from 'nodemailer';

const host = process.env.FIRESTORE_EMULATOR_HOST;
const project = 'demo-loopflow';
const path = 'projects/' + project + '/databases/(default)/documents';
const base = 'http://' + host + '/v1/' + path;
const requestId = () => randomUUID().replaceAll('-', '').slice(0, 20);
const string = stringValue => ({ stringValue });

// Unsigned fixture identities are only used with the local emulator.
function identity(uid, email, verified = true) {
  const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  return 'Bearer ' + encode({ alg: 'none' }) + '.' + encode({
    sub: uid, user_id: uid, aud: project, iss: 'https://securetoken.google.com/' + project,
    iat: now, exp: now + 3600, email, email_verified: verified,
    firebase: { sign_in_provider: email ? 'google.com' : 'anonymous' }
  }) + '.';
}

function submit(uid, id, fields = {}, withCooldown = true) {
  const write = (key, fields, fieldPath) => ({
    update: { name: path + '/' + key, fields },
    updateTransforms: [fieldPath, ...(fieldPath === 'createdAt' ? ['retentionStart'] : [])]
      .map(fieldPath => ({ fieldPath, setToServerValue: 'REQUEST_TIME' }))
  });
  const writes = [write('contactRequests/' + id, {
    email: string('reader+test@example.org'), topic: string('Bug report'),
    message: string('Something broke.\nPlease help.'), ...fields
  }, 'createdAt')];
  if (withCooldown) writes.unshift(write('contactLimits/' + uid, { requestId: string(id) }, 'sentAt'));
  return fetch(base + ':commit', {
    method: 'POST', headers: { authorization: identity(uid), 'content-type': 'application/json' },
    body: JSON.stringify({ writes })
  });
}

test('Private contact submissions and admin-only email replies', { skip: !host }, async t => {
  assert.match(host, /^(localhost|127\.0\.0\.1):\d+$/);
  const uid = requestId();
  const id = requestId();
  const url = base + '/contactRequests/' + id;
  const admin = identity('admin', 'harshal6805@gmail.com');
  const outsider = identity('other', 'other@example.org');
  const unverified = identity('unverified', 'harshal6805@gmail.com', false);
  const read = authorization => fetch(url, { headers: { authorization } });
  const created = await submit(uid, id);
  assert.equal(created.status, 200, await created.text());
  assert.equal((await submit(uid, requestId())).status, 403);
  assert.equal((await submit(requestId(), requestId(), {}, false)).status, 403);
  for (const fields of [{ reply: string('fake') }, { email: string('a@b.org,evil@example.org') },
    { topic: string('unknown') }, { message: string(' \n ') }, { message: string('a'.repeat(4001)) }]) {
    assert.equal((await submit(requestId(), requestId(), fields)).status, 403);
  }
  for (const token of [identity(uid), outsider, unverified]) {
    assert.equal((await read(token)).status, 403);
  }
  assert.equal((await read(admin)).status, 200);
  for (const [token, field] of [[admin, 'email'], [identity(uid), 'email'], [identity(uid), 'reply']]) {
    const changed = await fetch(base + ':commit', {
      method: 'POST', headers: { authorization: token, 'content-type': 'application/json' },
      body: JSON.stringify({ writes: [{
        update: { name: path + '/contactRequests/' + id, fields: { [field]: string('changed@example.org') } },
        updateMask: { fieldPaths: [field] }, currentDocument: { exists: true }
      }] })
    });
    assert.equal(changed.status, 403);
  }

  process.env.LOOPFLOW_FIREBASE_PROJECT = project;
  delete process.env.GMAIL_USER;
  delete process.env.GMAIL_APP_PASSWORD;
  const { default: api } = await import('../api/contact-reply.mjs');
  const original = globalThis.fetch;
  const attempts = [];
  let failure = 'EAUTH';
  t.mock.method(nodemailer, 'createTransport', options => ({
    async sendMail(message) {
      attempts.push({ options, message });
      if (failure) throw Object.assign(new Error('SMTP failed'), { code: failure });
      return { messageId: 'receipt' };
    }
  }));
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    return original(url.replace('https://firestore.googleapis.com', 'http://' + host), options);
  });
  const send = (authorization, reply = '  Please retry.  ', extra = {}) => api.fetch(new Request('http://localhost/api/contact-reply', {
    method: 'POST', headers: { authorization },
    body: JSON.stringify({ id, reply, to: 'ignored@example.org', ...extra })
  }));
  assert.equal((await send(outsider)).status, 403);
  assert.equal((await send(admin, ' ')).status, 400);
  assert.equal((await send(admin)).status, 503);
  assert(!(await (await read(admin)).json()).fields.reply);
  process.env.GMAIL_USER = 'loopflow.fixture@gmail.com';
  process.env.GMAIL_APP_PASSWORD = 'abcd efgh ijkl mnop';
  assert.equal(attempts.length, 0);
  const failed = await send(admin);
  assert.equal(failed.status, 502, await failed.text());
  assert.equal(attempts.length, 1);
  const pending = (await (await read(admin)).json()).fields;
  assert.equal(pending.reply.stringValue, 'Please retry.');
  assert.equal(pending.attemptedAt.nullValue, null);
  assert(!pending.emailId);
  assert.equal((await send(admin, 'Another reply')).status, 409);
  failure = null;
  const races = await Promise.all([send(admin), send(admin)]);
  assert(races.some(response => response.status === 200));
  assert.equal((await send(admin)).status, 200);
  assert.equal(attempts.length, 2);
  assert.deepEqual(attempts[0], attempts[1]);
  const { options, message } = attempts[1];
  assert.equal(options.service, 'gmail');
  assert.equal(options.auth.pass, 'abcdefghijklmnop');
  assert.equal(options.auth.user, process.env.GMAIL_USER);
  assert.equal(message.from.address, process.env.GMAIL_USER);
  assert.deepEqual(message.to, { address: 'reader+test@example.org' });
  assert.match(message.text, /^Please retry\./);
  const saved = (await (await read(admin)).json()).fields;
  assert.equal(saved.emailId.stringValue, 'receipt');
  assert(saved.repliedAt.timestampValue);

  // A timeout can also mean SMTP accepted the message. Do not send it again
  // automatically or on a second click while the original function could be active.
  failure = 'ETIMEDOUT';
  const otherId = requestId();
  assert.equal((await submit(requestId(), otherId)).status, 200);
  const resend = extra => send(admin, 'Check Sent', { id: otherId, ...extra });
  assert.equal((await resend()).status, 502);
  const other = await fetch(base + '/contactRequests/' + otherId, { headers: { authorization: admin } });
  const previousAttempt = Date.parse((await other.json()).fields.attemptedAt.timestampValue);
  assert.equal((await resend()).status, 409);
  assert.equal((await resend({ action: 'retry', previousAttempt })).status, 409);
  assert.equal((await resend({ action: 'confirm', previousAttempt })).status, 200);
  assert.equal((await resend()).status, 200);
  assert.equal(attempts.length, 3);
});
