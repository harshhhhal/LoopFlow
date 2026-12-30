import nodemailer from 'nodemailer';

// Firestore authorizes the admin's Firebase ID token using the same rules as the inbox.
// No service account or email credentials are needed in the browser.
const project = process.env.LOOPFLOW_FIREBASE_PROJECT || 'loopflow-37120';
const documents = 'https://firestore.googleapis.com/v1/projects/' + project + '/databases/(default)/documents';
const fail = (status, error) => Response.json({ error }, { status });
const sent = () => Response.json({ sent: true });

async function reply(request) {
  if (request.method !== 'POST') return fail(405, 'Use POST.');
  const authorization = request.headers.get('authorization');
  if (!/^Bearer \S+$/.test(authorization)) return fail(401, 'Sign in to reply.');
  const body = await request.json().catch(() => null);
  const id = body?.id;
  const text = typeof body?.reply === 'string' ? body.reply.trim() : '';
  if (typeof id !== 'string' || !/^[A-Za-z0-9]{20}$/.test(id) || !text || text.length > 4000) {
    return fail(400, 'Check the request and enter a reply of up to 4,000 characters.');
  }

  const url = documents + '/contactRequests/' + id;
  const headers = { authorization, 'content-type': 'application/json' };
  const result = await fetch(url, { headers, signal: AbortSignal.timeout(8000) });
  if ([401, 403].includes(result.status)) return fail(403, 'Sign in with an authorized Google account.');
  if (result.status === 404) return fail(404, 'Message not found.');
  if (!result.ok) return fail(502, 'Could not load the message. Try again.');
  const record = await result.json();
  const { email, reply, emailId, topic, attemptedAt } = record.fields;
  if (reply && reply.stringValue !== text) return fail(409, 'Another reply is already saved. Check the inbox.');
  if (emailId) return sent();
  const to = email?.stringValue;
  if (!to || !/^[^@\s,;<>]+@([a-z0-9-]+\.)+[a-z0-9-]+$/i.test(to)) {
    return fail(400, 'This message has an invalid email address.');
  }
  // Compare update times so only one admin can start a send at a time.
  let updateTime = record.updateTime;
  function commit(fields, updateTransforms = []) {
    const write = {
      update: { name: record.name, fields },
      updateMask: { fieldPaths: Object.keys(fields) },
      currentDocument: { updateTime }, updateTransforms
    };
    return fetch(documents + ':commit', {
      method: 'POST', headers, body: JSON.stringify({ writes: [write] }), signal: AbortSignal.timeout(8000)
    });
  }
  const markSent = messageId => commit({ emailId: { stringValue: messageId } },
    [{ fieldPath: 'repliedAt', setToServerValue: 'REQUEST_TIME' }]);

  // SMTP has no idempotency keys. A lost response can mean Gmail already accepted
  // the email. Never repeat a send on a replayed POST or while a function is running.
  const uncertain = reply && attemptedAt?.nullValue === undefined;
  if (uncertain) {
    const previousAttempt = attemptedAt ? Date.parse(attemptedAt.timestampValue) : null;
    if (body.previousAttempt !== previousAttempt) {
      return fail(409, 'Check the latest attempt in Gmail’s Sent folder.');
    }
    if (body.action === 'confirm') {
      const saved = await markSent('confirmed-in-gmail');
      return saved.ok ? sent() : fail(409, 'Check the latest status in the inbox.');
    }
    if (body.action !== 'retry') {
      return fail(409, 'Check Gmail’s Sent folder before retrying this reply.');
    }
    if (Date.now() - Date.parse(updateTime) < 60000) {
      return fail(409, 'Sending may still be in progress. Wait a minute before retrying.');
    }
  } else if (body.action === 'confirm' || (!reply && body.action === 'retry')) {
    return fail(409, 'Check the latest status in the inbox.');
  }

  const user = process.env.GMAIL_USER?.trim();
  const pass = process.env.GMAIL_APP_PASSWORD?.replace(/\s/g, '');
  if (!/^[a-z0-9.]+@gmail\.com$/i.test(user) || pass?.length !== 16) {
    return fail(503, 'Check GMAIL_USER and the 16-character GMAIL_APP_PASSWORD in Vercel.');
  }
  const reserved = await commit({ reply: { stringValue: text } },
    [{ fieldPath: 'attemptedAt', setToServerValue: 'REQUEST_TIME' }]);
  if (!reserved.ok) return fail(409, 'Could not save your reply. Check the inbox before retrying.');
  updateTime = (await reserved.json()).writeResults[0].updateTime;

  const transport = nodemailer.createTransport({
    service: 'gmail', auth: { user, pass },
    connectionTimeout: 8000, greetingTimeout: 8000, socketTimeout: 12000,
    disableFileAccess: true, disableUrlAccess: true
  });
  let receipt;
  try {
    receipt = await transport.sendMail({
      from: { name: 'LoopFlow Support', address: user },
      to: { address: to },
      subject: 'LoopFlow support — ' + topic.stringValue,
      text: text + '\n\n— LoopFlow support'
    });
  } catch (error) {
    if (error.code === 'EAUTH' || error.responseCode >= 400) {
      await commit({ attemptedAt: { nullValue: null } });
      return fail(502, error.code === 'EAUTH'
        ? 'Gmail sign-in failed. Check the app password in Vercel.'
        : 'Gmail rejected the message. Check the address and your sending limits.');
    }
    return fail(502, 'Delivery uncertain. Check Gmail’s Sent folder before retrying.');
  }
  const saved = await markSent(receipt.messageId);
  if (!saved.ok) return fail(502, 'Gmail accepted this reply. Check Sent and mark it sent here.');
  return sent();
}

export default {
  async fetch(request) {
    try {
      return await reply(request);
    } catch {
      return fail(502, 'Could not confirm delivery. Check Gmail’s Sent folder before retrying.');
    }
  }
};
