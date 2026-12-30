// Run after npm run build, with a local Firestore emulator. Never contact production.
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { randomUUID } = require('node:crypto');
const { initializeApp } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');
const address = process.env.FIRESTORE_EMULATOR_HOST;
assert.match(address, /^127\.0\.0\.1:\d+$/);
const origin = 'http://' + address;
const db = getFirestore(initializeApp({ projectId:'demo-loopflow' }));

async function device(browser) {
  const page = await browser.newPage({serviceWorkers:'block'});
  const id = randomUUID();
  page.setDefaultTimeout(12000);
  page.on('pageerror', error => console.error(error.message));
  page.on('console', message => { if (message.type() === 'error') console.error(message.text().slice(0,250)); });
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin === origin && /^\/(google\.firestore\.|v1\/)/.test(url.pathname)) return route.continue();
    if (url.origin !== origin) return route.abort();
    if (url.pathname === '/vendor/firebase.js' && !url.search) {
      return route.fulfill({contentType:'application/javascript',body:`
        export * from './firebase.js?real';
        import {onSnapshot as listen} from './firebase.js?real';
        export function onSnapshot(ref, ...args) {
          const stop = listen(ref, ...args);
          if (ref.type === 'query') window.dropEntryListener = () => {
            stop();
            args.at(-1)(Object.assign(new Error('Stream interrupted'), {code:'unavailable'}));
          };
          return stop;
        }
      `});
    }
    if (url.pathname === '/js/firebase.js') {
      return route.fulfill({contentType:'application/javascript',body:`
        import { initializeApp, getFirestore, connectFirestoreEmulator } from '../vendor/firebase.js';
        export const auth={}, firebaseReady=true, db=getFirestore(initializeApp({projectId:'demo-loopflow'}));
        connectFirestoreEmulator(db,'127.0.0.1',${address.split(':')[1]},{mockUserToken:{sub:'${id}'}});
        export const ensureAnonymousUser=async()=>({uid:'${id}'});
      `});
    }
    const file = 'public' + (url.pathname === '/' ? '/index.html' : url.pathname === '/chat' ? '/chat.html' : url.pathname);
    return fs.existsSync(file) ? route.fulfill({path:file}) : route.abort();
  });
  return page;
}

(async () => {
  const browser = await chromium.launch({channel:'chrome',headless:true});
  const host = await device(browser), guest = await device(browser);
  try {
    await host.goto(origin);
    await host.click('[data-action=create]');
    await host.click('#create-room-confirm');
    const code = (await host.innerText('.room-code-digits')).replace(/\s/g,'');
    const session = db.doc('sessions/'+(await db.doc('invites/'+code).get()).get('sessionId'));
    assert.match(code,/^[A-HJ-NP-Z2-9]{6}$/);
    await guest.goto(origin+'/chat#room='+code.toLowerCase());
    for (const page of [host,guest]) {
      await page.waitForSelector('#room-message:visible');
      await page.waitForFunction(()=>document.querySelector('#sidebar-device-count').textContent==='2 connected');
      assert.equal(page.url(),origin+'/chat');
    }
    const third = await device(browser);
    await third.goto(origin);
    await third.click('[data-action=join]');
    await third.fill('#join-code',code.toLowerCase());
    await third.click('#connect-room');
    await third.waitForSelector('#retry-room');
    assert.match(await third.innerText('body'),/Room full/);
    await third.close();
    await host.fill('#room-message','private string');
    await host.click('#send-msg-btn');
    await guest.waitForSelector('.message-bubble');
    assert.equal(await guest.innerText('.message-bubble p'),'private string');
    await guest.fill('#room-message','guest reply');
    await guest.click('#send-msg-btn');
    await host.getByText('guest reply',{exact:true}).waitFor();
    await guest.evaluate(() => window.dropEntryListener());
    assert.match(await guest.innerText('#chat-devices-count'), /Reconnecting/);
    await host.fill('#room-message','after interruption');
    await host.click('#send-msg-btn');
    await guest.getByText('after interruption',{exact:true}).waitFor({timeout:5000});
    await guest.waitForFunction(()=>document.querySelector('#sidebar-device-count').textContent==='2 connected');
    assert.equal(await guest.locator('.message-bubble').count(),3);
    await guest.context().setOffline(true);
    await host.fill('#room-message','while away');
    await host.click('#send-msg-btn');
    await host.waitForFunction(() => !document.querySelector('#send-msg-btn').disabled);
    await guest.context().setOffline(false);
    await guest.getByText('while away',{exact:true}).waitFor();
    assert.equal(await guest.locator('.message-bubble').count(),4);
    await guest.reload();
    await guest.waitForSelector('.message-bubble');
    for (const bytes of [16,600000]) {
      const data = Buffer.alloc(bytes,42), name = 'private-file-'+bytes+'.txt';
      await guest.setInputFiles('#room-file',{name,mimeType:'text/plain',buffer:data});
      const link = host.locator('#room-files a[download="'+name+'"]');
      await link.waitFor();
      const download = host.waitForEvent('download');
      await link.click();
      assert.deepEqual(fs.readFileSync(await (await download).path()),data);
      await guest.waitForSelector('.upload-bubble-cancel',{state:'detached'});
    }
    const entries = await session.collection('entries').get();
    assert.equal(entries.size,6);
    for (const item of entries.docs) {
      assert(item.get('payload') instanceof Buffer);
      assert(!JSON.stringify(item.data()).includes('private'));
    }
    const totals = () => db.collection('usageEvents').where('sessionId','==',session.id).get();
    assert.equal((await totals()).size,6);
    await host.click('#clear-room-btn');
    await host.click('#modal-confirm-action');
    await guest.waitForSelector('.room-empty');
    await host.waitForFunction(()=>document.querySelector('#toast').textContent.includes('content cleared'));
    for (const name of ['entries','parts']) assert.equal((await session.collection(name).get()).size,0);
    assert.equal((await totals()).size,6);
    await host.fill('#room-message','disposable close test');
    await host.click('#send-msg-btn');
    await guest.waitForSelector('.message-bubble');
    await host.click('#chat-header-leave-btn');
    await host.click('#modal-confirm-action');
    await guest.waitForSelector('.room-closed-notice');
    assert.equal(await guest.evaluate(()=>sessionStorage.getItem('loopflow_private_room')),null);
    await host.waitForURL(origin+'/');
    assert.equal((await session.collection('entries').get()).size,0);
    assert.equal((await totals()).size,7);
    console.log('Two encrypted browser sessions passed joining, third-device rejection, two-way chat, interrupted listener and network recovery, reload, downloads, clear, close and reporting.');
  } catch (error) {
    for (const page of [guest,host]) console.error(page.url(),await page.locator('body').innerText({timeout:1500}).catch(()=>null));
    throw error;
  } finally { await browser.close(); await db.terminate(); }
})().catch(error=>{console.error(error);process.exitCode=1;});
