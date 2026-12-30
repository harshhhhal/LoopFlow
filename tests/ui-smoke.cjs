// Run with Node, Playwright and an installed Chrome. All requests stay in the fixture.
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '../public');
const origin = 'https://loopflow.test';
const viewports = [[1440,900],[1024,768],[820,1180],[768,1024],[720,700],[701,720],
  [700,680],[600,800],[430,932],[390,844],[360,640],[320,568],[667,375],[844,390],[1024,500]];

const mockCloud = `
const wait = () => new Promise(resolve => setTimeout(resolve, 250));
export const firebaseReady = true, db = {}, ensureAnonymousUser = async () => ({uid:'me'});
export const createRoom = async () => { await wait(); return {mode:'firebase'}; };
export const makeRoomCode = () => 'K7M4XR';
export const joinRoom = async code => { await wait(); if (code === 'B99P99') throw Error('Room missing'); };
export const deleteRoom = async () => {}, leaveRoomPresence = async () => {};
export const forgetRoom = () => {};
export const watchRoom = (code, cb) => {
  window.presence = cb;
  cb({status:'active',activeUsers:1,expiresAt: Date.now()+600000});
  return () => {};
};
export const query = q => q, collection = (...args) => args.at(-1), orderBy = () => {}, serverTimestamp = Date.now;
export const onSnapshot = (name, cb) => {
  window[name] = rows => cb({docs:rows.map((row,i) => ({id:String(i), data:()=>row}))});
  window[name]([]);
  return () => {};
};
export const watchEntries = (code,messages,files) => {
  window.messages = messages;
  window.files = files;
  files([]);
  messages([]);
  return () => {};
};
export const sendRoomMessage = async (name, value) => {
  await wait();
  if (window.failSend) throw Error('Send failed');
  window.messages([value]);
};
export const uploadRoomFile = (id,file,progress,signal) => new Promise((resolve,reject) => {
  progress(100);
  signal.addEventListener('abort', () => reject(new DOMException('Canceled','AbortError')));
});
`;
const file = {fileName:'sample.pdf',fileSize:3,fileURL:'data:application/pdf;base64,QUJD',fileType:'application/pdf'};
const files = Array.from({length:14}, (_,i)=>({...file,fileName:'sample-'+i+'.pdf',filePath:i?'':'folder/file.pdf'}));

async function fixturePage(browser, options = {}) {
  const page = await browser.newPage({serviceWorkers:'block', ...options});
  page.setDefaultTimeout(4000);
  const errors = [];
  let offline = false;
  page.on('pageerror', e => { errors.push(e.message); console.error(e); });
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    const js = body => route.fulfill({body,contentType:'application/javascript'});
    if (url.pathname === '/vendor/firebase.js' && offline) return route.abort();
    if (url.origin !== origin) return route.abort();
    if (url.pathname === '/js/cloud.js' && !url.search) return offline ? route.abort() : js(mockCloud);
    const name = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
    const local = path.resolve(root, name.includes('.') ? name : name+'.html');
    if (!local.startsWith(root+path.sep) || !fs.existsSync(local)) return route.abort();
    return route.fulfill({path:local});
  });
  return {page, errors, disconnect:()=>{offline=true;}};
}

async function checkLandingContent(page) {
  assert.equal(await page.innerText('.simple-home-header-actions a'), 'Help');
  assert.equal(await page.locator('a[href*="#contact"]').count(), 0);
  const headline = await page.innerText('.simple-home-intro h1');
  assert.equal(headline.replace(/\s+/g, ' '), 'Move it. Then forget it.');
  assert.equal(await page.innerText('.simple-home-intro > p'),
    'Share text, links, and files between devices. No account needed.');
  assert(await page.isVisible('.home-transfer'));
  assert(await page.isVisible('.simple-home-footer'));
  assert.equal(await page.innerText('.simple-home-footer > span:first-child'), 'Rooms close automatically.');
  assert.equal(await page.getAttribute('.simple-home-footer a', 'href'), 'https://github.com/harshhhhal/LoopFlow');
}

async function testPhone(browser) {
  const {page, errors} = await fixturePage(browser, {isMobile:true, hasTouch:true});
  const sizes = [[320,568],[360,640],[390,844],[430,932],[568,320],[667,375],[844,390]];
  await page.goto(origin);
  await page.waitForSelector('.page-loader.is-done', {state:'attached'});
  for (const [width,height] of sizes) {
    await page.setViewportSize({width,height});
    await checkLandingContent(page);
    assert(await page.isHidden('#home-steps'));
    assert(await page.isVisible('.home-help-toggle'));
    const actions = await page.locator('.simple-home-actions button').evaluateAll(buttons =>
      buttons.map(button=>button.getBoundingClientRect().toJSON()));
    for (const action of actions) {
      assert(action.left>=0 && action.right<=width && action.height>=44 && action.bottom<=height,
        'Home action outside '+width+'x'+height+' '+JSON.stringify(action));
    }
    assert(actions[1].top>actions[0].bottom);
    assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth &&
      document.documentElement.scrollHeight<=innerHeight+1),'Phone landing page overflow at '+width+'x'+height);
  }
  await page.tap('#theme-toggle');
  assert.equal(await page.getAttribute('#theme-toggle','aria-pressed'),'true');
  await page.tap('.home-help-toggle');
  assert.equal(await page.getAttribute('.home-help-toggle','aria-expanded'),'true');
  assert.equal(await page.locator('#home-steps li:visible').count(),3);
  await checkLandingContent(page);
  await page.setViewportSize({width:320,height:568});
  await page.tap('.home-help-toggle');
  assert(await page.isHidden('#home-steps'));
  await page.tap('[data-action=create]');
  await page.waitForSelector('#create-room-confirm');
  await page.tap('#modal-close');
  await page.tap('[data-action=join]');
  await page.waitForSelector('#join-code');
  await page.tap('#modal-close');
  await page.tap('#theme-toggle');
  await page.setViewportSize({width:390,height:844});
  await page.goto(origin+'/chat?room=K7M4XR&creator=1');
  await page.waitForSelector('.room-empty');
  await page.evaluate(()=>{
    window.presence({status:'active',activeUsers:2,expiresAt:Date.now()+600000});
    window.messages(Array.from({length:30},(_,i)=>({content:'Message '+i})));
  });
  assert.equal(await page.innerText('#chat-devices-count'),'2 devices connected');
  assert.equal(await page.locator('#chat-status-text').count(),0);
  await page.tap('#room-message');
  await page.keyboard.type('First line');
  await page.keyboard.press('Enter');
  assert.equal(await page.inputValue('#room-message'),'First line\n');
  const draft = 'An unbroken link '+ 'a'.repeat(180) + '\nLast line';
  await page.fill('#room-message',draft);
  for (const [width,height] of sizes) {
    await page.setViewportSize({width,height});
    const available = width>height ? 175 : Math.round(height*.48);
    // Simulate an on-screen keyboard that pans and shrinks only the visual viewport.
    await page.evaluate(h=>{
      Object.defineProperties(visualViewport,{
        height:{configurable:true,value:h}, offsetTop:{configurable:true,value:16}
      });
      visualViewport.dispatchEvent(new Event('resize'));
    },available);
    await page.waitForTimeout(100);
    const metrics = await page.evaluate(()=>{
      const field = document.querySelector('#room-message');
      const list = document.querySelector('#room-messages');
      const send = document.querySelector('#send-msg-btn').getBoundingClientRect();
      return {
        width:field.clientWidth, rows:field.clientHeight/24, overflow:field.scrollWidth-field.clientWidth,
        bottom:document.querySelector('#room-composer').getBoundingClientRect().bottom,
        sendRight:send.right, sendTop:send.top, listHeight:list.clientHeight,
        gap:list.scrollHeight-list.clientHeight-list.scrollTop,
        tail:field.scrollHeight-field.clientHeight-field.scrollTop
      };
    });
    const hint = width+'x'+height+' '+JSON.stringify(metrics);
    assert(metrics.width>=166 && metrics.overflow<=1 && Number.isInteger(metrics.rows),hint);
    assert(metrics.bottom<=available+16 && metrics.sendRight<=width && metrics.sendTop>=16,hint);
    assert(metrics.listHeight>50 && metrics.tail<=1 && metrics.gap<=1,hint);
    assert.equal(await page.inputValue('#room-message'),draft);
    await page.evaluate(()=>{
      delete visualViewport.height;
      delete visualViewport.offsetTop;
      visualViewport.dispatchEvent(new Event('resize'));
    });
  }
  await page.setViewportSize({width:390,height:844});
  await page.tap('#send-msg-btn');
  await page.waitForFunction(()=>document.querySelectorAll('.message-bubble').length===1);
  assert.equal(await page.inputValue('#room-message'),'');
  assert.equal(await page.locator('#room-message').evaluate(el=>el.clientHeight),24);
  assert.deepEqual(errors,[]);
  await page.close();
  console.log('Phone landing actions, device count, keyboard, draft rotation and tap to send passed');
}

async function testBrowserToolbar(browser) {
  const {page,errors} = await fixturePage(browser,{isMobile:true,hasTouch:true,viewport:{width:412,height:781}});
  // Stand in for the QR library's generated element so the test stays offline.
  await page.addInitScript(()=>{
    window.QRCode = class {
      static CorrectLevel = {H:1};
      constructor(host,options) {
        const canvas = document.createElement('canvas');
        canvas.width = options.width;
        canvas.height = options.height;
        host.append(canvas);
      }
    };
    Object.defineProperty(navigator,'clipboard',{value:{writeText:async text=>{window.copied=text;}}});
  });
  await page.goto(origin+'/chat?room=K7M4XR');
  await page.waitForSelector('.room-empty');
  assert.equal(await page.textContent('#chat-room-code-text'),'K7M4XR');
  assert.equal(await page.textContent('#chat-sidebar-code'),'K7M4XR');
  const names = ['Screenshot_20261229_230729_Brave.png','Screenshot_20261229_230812_Chrome.png','CN_Top_25_Questions.pdf'];
  const rows = names.map(fileName=>({...file,fileName}));
  for (const [width,height,bar] of [[412,781,56],[411,781,48],[320,568,48],[412,781,0]]) {
    await page.setViewportSize({width,height});
    const bottom=height-bar;
    await page.evaluate(visibleHeight=>{
      Object.defineProperty(visualViewport,'height',{configurable:true,value:visibleHeight});
      visualViewport.dispatchEvent(new Event('resize'));
    },bottom);
    for (const selector of ['#room-composer','#send-msg-btn','#room-message']) {
      const box = await page.locator(selector).boundingBox();
      assert(box.y+box.height<=bottom,selector+' obscured by '+bar+'px toolbar');
    }
    assert(await page.isVisible('.simple-chat-heading'));
    await page.tap('#info-tab');
    await page.evaluate(data=>window.files(data),rows);
    const info = page.locator('#chat-secondary-column');
    assert(await info.evaluate(el=>el.scrollWidth<=el.clientWidth && el.getBoundingClientRect().bottom<=visualViewport.height));
    assert.deepEqual(await page.locator('#room-files b').allTextContents(),names);
    const copy = await page.locator('#copy-sidebar-code').boundingBox();
    const qr = await page.locator('#chat-qr-container').boundingBox();
    assert(copy.x+copy.width<=qr.x && qr.width>=88 && Math.abs(qr.height-qr.width)<1);
    if (width>=410) assert(await info.evaluate(el=>el.scrollHeight<=el.clientHeight));
    await page.tap('#copy-sidebar-code');
    assert.equal(await page.evaluate(()=>window.copied),'K7M4XR');
    await page.tap('.open-room-qr');
    await page.waitForSelector('#modal-qr-container canvas');
    assert.equal(await page.innerText('#modal-content .modal-title'),'Room K7M4XR');
    assert(await page.locator('.room-modal').evaluate(el=>el.getBoundingClientRect().bottom<=visualViewport.height));
    await page.tap('#modal-close');
    await page.evaluate(data=>window.files(data),[...rows,...files,{...file,fileName:'x'.repeat(220)+'.pdf'}]);
    await info.evaluate(el=>{el.scrollTop=el.scrollHeight;});
    const last = await page.locator('#room-files > :last-child').boundingBox();
    assert(last.y+last.height<=bottom && last.x+last.width<=width);
    await info.evaluate(el=>{el.scrollTop=0;window.files([]);});
    assert(await page.isHidden('#download-all-files-btn'));
    await page.tap('#chat-tab');
  }
  assert.deepEqual(errors,[]);
  await page.close();
  console.log('Browser toolbar, compact room sharing, QR dialog, empty and long file lists passed');
}

async function run(browser) {
  const {page, errors, disconnect} = await fixturePage(browser);
  const wait = (ms=350) => page.waitForTimeout(ms);
  const go = async (p='/') => { await page.goto(origin+p); await wait(400); };
  const size = async (width,height) => { await page.setViewportSize({width,height}); await wait(60); };
  const click = selector => page.locator(selector).first().click();
  const key = k => page.keyboard.press(k);
  const visible = s => page.isVisible(s);
  const focus = () => page.evaluate(()=>document.activeElement.id);
  const room = '/chat?room=K7M4XR&creator=1';
  await go();
  await checkLandingContent(page);
  assert(await visible('#home-steps'));
  assert(!await visible('.home-help-toggle'));
  await size(320,568);
  assert.equal(await page.locator('.simple-home-main').evaluate(n=>getComputedStyle(n).display),'grid');
  await click('[data-action=create]');
  assert.equal(await page.locator(':focus').getAttribute('data-duration'),'30');
  await click('[data-duration="120"]');
  await size(1280,800);
  assert.equal(await page.locator('[aria-pressed=true][data-duration]').getAttribute('data-duration'),'120');
  await click('#create-room-confirm');
  await key('Escape');
  await click('[data-action=join]');
  await wait();
  assert(await visible('#join-code'));
  await page.evaluate(()=>delete window.BarcodeDetector);
  await click('#scan-room-btn');
  assert(!await visible('#join-scanner'));
  await page.fill('#join-code','b99 p99');
  assert.equal(await page.inputValue('#join-code'),'B99P99');
  await key('Enter');
  await wait();
  assert.equal(await page.locator('#connect-room span').count(),2);
  await page.fill('#join-code','K7M4XR');
  await key('Enter');
  await key('Escape');
  await wait();
  assert.equal(page.url(),origin+'/');
  assert.equal(await page.locator(':focus').getAttribute('data-action'),'join');
  await click('[data-action=create]');
  await click('#create-room-confirm');
  await page.waitForSelector('#waiting-expiry');
  await page.evaluate(()=>window.presence(null));
  assert(!await visible('#room-modal'));
  await click('[data-action=join]');
  const lanLink = 'http://192.168.1.2:3847/chat?room=K7M4XR&mode=lan';
  await page.route(lanLink, route => route.fulfill({body:'Simulated LAN destination'}));
  await page.evaluate(link => {
    const video = document.querySelector('#join-qr-video');
    Object.defineProperty(video, 'readyState', {value:4});
    video.play = async () => {};
    Object.defineProperty(navigator, 'mediaDevices', {value:{getUserMedia:async () => new MediaStream()}});
    window.BarcodeDetector = class { async detect() { return [{rawValue:link}]; } };
  }, lanLink);
  await click('#scan-room-btn');
  await page.waitForSelector('#qr-room-join');
  assert((await page.innerText('.qr-room-found')).includes('K7M4XR'));
  assert((await page.innerText('.qr-room-found')).includes(new URL(lanLink).origin));
  assert.equal(page.url(),origin+'/');
  await click('#qr-room-join');
  await page.waitForURL(lanLink);
  console.log('Room entry, resize, scanner fallback, simulated LAN QR, focus, pending operations and closure passed');
  await go(room);
  await page.waitForFunction(()=>typeof window.files === 'function');
  await page.evaluate(data=>window.files(data), files);
  for (const [width,height] of viewports) {
    await size(width,height);
    const compact = width<=768;
    assert.equal(await visible('.chat-mobile-tabs'),compact);
    if (compact) await click('#chat-tab');
    await page.fill('#room-message','text\n'.repeat(12));
    const dims = await page.evaluate(()=>{
      const rect = s=>document.querySelector(s).getBoundingClientRect();
      return [rect('#room-messages').height,rect('#room-composer').bottom,rect('#chat-header-leave-btn').right];
    });
    assert(dims[0]>50 && dims[1]<=height && dims[2]<=width, 'Chat '+width+'x'+height+' '+dims);
    if (compact) {
      await page.focus('#chat-tab');
      await key('ArrowRight');
      assert.equal(await focus(),'info-tab');
    }
    for (const selector of ['#download-all-files-btn','#room-files > :last-child']) {
      const item = page.locator(selector);
      await item.scrollIntoViewIfNeeded();
      const hit = await item.evaluate(el=>{
        const r=el.getBoundingClientRect();
        return el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
      });
      assert(hit, selector+' unreachable at '+width+'x'+height);
    }
    if (compact) await click('#chat-tab');
  }
  console.log('Chat, composer and scrollable downloads passed at all 15 viewports');
  await size(390,844);
  await click('#info-tab');
  await page.evaluate(()=>window.messages(Array.from({length:40},(_,i)=>({content:'Message '+i}))));
  await click('#chat-tab');
  await wait(100);
  assert(await page.locator('#room-messages').evaluate(n=>n.scrollTop>0));
  for (const command of ['Control+d','Control+l']) {
    await key(command);
    assert.equal(await focus(),'modal-cancel-action');
    await key('Escape');
  }
  await click('.simple-room-brand');
  assert(await visible('#modal-confirm-action'));
  await key('Escape');
  await click('#upload-menu-toggle');
  await key('Escape');
  assert(!await visible('#upload-picker-menu'));
  await key('Tab');
  assert.equal(await focus(),'room-message');
  await page.evaluate(()=>Object.defineProperty(navigator,'clipboard',{value:undefined,configurable:true}));
  await click('#chat-room-badge');
  assert.match(await page.innerText('#toast'),/unavailable/);
  await page.evaluate(()=>Object.defineProperty(navigator,'clipboard',{value:{readText:async()=>'B',writeText:async()=>window.copied=true}}));
  await page.fill('#room-message','AC');
  await page.locator('#room-message').evaluate(n=>n.setSelectionRange(1,1));
  await click('#upload-menu-toggle');
  await click('#send-clipboard-btn');
  assert(!await visible('#upload-picker-menu'));
  assert.equal(await page.inputValue('#room-message'),'ABC');
  await page.evaluate(()=>window.failSend=true);
  await click('#send-msg-btn');
  await page.fill('#room-message','new draft');
  await page.waitForSelector('.retry-send');
  assert.equal(await page.innerText('#toast'),'Message could not be sent');
  assert.equal(await page.inputValue('#room-message'),'new draft');
  await page.evaluate(()=>window.failSend=false);
  await click('.retry-send');
  await wait();
  assert(!await visible('.retry-send'));
  await page.evaluate(()=>window.messages([{content:'See (https://example.com/a(b)).'}]));
  assert.equal(await page.locator('.chat-message-link').getAttribute('href'),'https://example.com/a(b)');
  await page.locator('.chat-message-link').evaluate(el=>{el.addEventListener('click',e=>e.preventDefault());el.click()});
  assert(!await page.evaluate(()=>window.copied));
  console.log('Shortcuts, clipboard, failed sends, retry, tab updates and links passed');
  const sample = name=>({name,mimeType:'text/plain',buffer:Buffer.from('sample')});
  await page.setInputFiles('#room-file',[sample('a.txt'),sample('b.txt')]);
  assert.equal(await page.locator('[role=progressbar]').first().getAttribute('aria-valuenow'),'99');
  await page.setInputFiles('#room-file',sample('other.txt'));
  assert.match(await page.innerText('#toast'),/in progress/);
  await click('.upload-bubble-cancel');
  await wait();
  assert.equal(await page.locator('.upload-bubble-cancel').count(),0);
  await page.evaluate(()=>window.messages([{type:'uploading',status:'cancelled',senderId:'other',fileName:'test.txt'}]));
  assert(!await visible('.room-message-own'));
  await page.evaluate(()=>window.messages([]));
  assert(!await visible('.upload-cancelled'));
  await click('#info-tab');
  await page.evaluate(()=>{
    window.downloads=0;
    document.addEventListener('click',e=>{
      if(e.target.matches('a[href^="blob:"]')) {e.preventDefault();window.downloads++}
    });
  });
  await click('#room-files a');
  await page.waitForFunction(()=>window.downloads===1);
  await page.evaluate(()=>window.messages([{content:'hello'}]));
  await wait(1550);
  await click('#room-files a');
  await page.waitForFunction(()=>window.downloads===2);
  await click('#download-all-files-btn');
  await page.waitForFunction(()=>window.downloads===3);
  await page.evaluate(()=>window.presence({status:'expired'}));
  await key('Escape');
  assert(await visible('.room-closed-notice'));
  assert(!await visible('#chat-view'));
  console.log('Upload cancellation, progress, repeat downloads, ZIP and expiry passed');
  await go('/chat');
  await page.waitForURL(origin+'/');
  assert.equal(page.url(),origin+'/');
  await go('/chat?room=K7M4XR&mode=lan');
  assert(await visible('#retry-room'));
  disconnect();
  await go();
  await click('#theme-toggle');
  assert.equal(await page.getAttribute('#theme-toggle','aria-pressed'),'true');
  await click('[data-action=create]');
  await click('#create-room-confirm');
  await wait();
  assert.match(await page.innerText('#toast'),/Check your internet connection/);
  await key('Escape');
  await click('.simple-home-header-actions a');
  await page.waitForSelector('#tab-overview');
  assert.equal(await page.title(), 'Help | LoopFlow');
  assert.equal(await page.getAttribute('#theme-toggle','aria-pressed'),'true');
  assert(await visible('#overview'));
  await click('.help-actions a[href="#how"]');
  assert(await visible('#how'));
  await key('ArrowLeft');
  assert(await visible('#features'));
  await click('#tab-faq');
  await click('summary');
  assert(await visible('#faq details[open]'));
  await page.focus('#tab-faq');
  await key('ArrowRight');
  assert.equal(await focus(), 'tab-privacy');
  assert.equal(new URL(page.url()).hash, '#privacy');
  await page.reload();
  assert(await visible('#privacy'));
  assert.equal(await page.getAttribute('#tab-privacy','aria-selected'),'true');
  assert.match(await page.innerText('#privacy'),/end-to-end encrypted/);
  const panelPositions = () => page.evaluate(() => {
    const panel = document.querySelector('[role=tabpanel]:not([hidden])');
    return [document.querySelector('#tab-contact'), panel.querySelector('h2'), panel.children[1]]
      .map((element, i) => {
        const { x, y } = element.getBoundingClientRect();
        return i === 2 ? [x] : [x, y];
      });
  });
  for (const width of [390, 780, 1024, 1440]) {
    await size(width, 760);
    const privacy = await panelPositions();
    await click('#tab-contact');
    assert.deepEqual(await panelPositions(), privacy, 'Help panels should align at ' + width);
    await click('#tab-privacy');
  }
  await size(390, 640);
  await page.evaluate(() => window.scrollTo({top: 100, behavior: 'instant'}));
  await click('#privacy .faq-contact');
  await page.waitForFunction(() => scrollY === 0);
  assert(await visible('#contact-form'));
  await click('#tab-privacy');
  const views = [];
  await page.route('**/api/page-view', route => {
    views.push(route.request().postDataJSON());
    return route.fulfill({status:204});
  });
  await click('#privacy details:nth-child(5) summary');
  assert.equal(await page.isChecked('#share-page-views'),false);
  await page.check('#share-page-views');
  await wait();
  assert.equal(views.length,1);
  assert.deepEqual(Object.keys(views[0]).sort(),['client','page']);
  assert.equal(views[0].page,'help');
  await page.uncheck('#share-page-views');
  assert.equal(await page.evaluate(()=>sessionStorage.getItem('loopflow_view_tab')),null);
  await click('#privacy details:nth-child(5) summary');
  await click('#privacy details:nth-child(3) summary');
  await page.waitForSelector('#privacy details:nth-child(3)[open] p');
  await page.evaluate(()=>window.scrollTo({top:0,behavior:'instant'}));
  for (const [width,height] of [[320,568],[390,844],[481,800],[761,760],[1440,900]]) {
    await size(width,height);
    assert(await page.evaluate(()=>{
      const tabs = [...document.querySelectorAll('.help-tabs a')];
      return scrollY===0 && document.documentElement.scrollWidth<=innerWidth && tabs.length===6 &&
        tabs.every(tab=>{
          const box = tab.getBoundingClientRect();
          return box.left>=0 && box.right<=innerWidth && box.height>=44 && tab.scrollWidth<=tab.clientWidth;
        });
    }), 'Privacy and all six tabs must fit at '+width);
  }
  await click('#tab-faq');
  await click('.faq-contact');
  assert(await visible('#contact-form'));
  await page.goBack();
  await page.waitForSelector('#faq');
  await page.goForward();
  await page.waitForSelector('#contact');
  await page.reload();
  assert(await visible('#contact'));
  assert.equal(await page.locator('[role=tabpanel]:visible').count(),1);
  for (const [width,height] of [[320,568],[390,844],[768,1024],[1440,900]]) {
    await size(width,height);
    assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth &&
      [...document.querySelectorAll('.help-tabs a, #contact-form, #contact-form textarea')].every(n=>{
        const box=n.getBoundingClientRect();
        return box.left>=0 && box.right<=innerWidth && box.height>=44;
      })), 'Contact must fit at '+width);
  }
  await page.fill('#contact-form input','reader@example.org');
  await page.selectOption('#contact-form select','Bug report');
  await page.fill('#contact-form textarea','   ');
  await click('#contact-form button');
  assert(await page.locator('#contact-form textarea:invalid').count());
  await page.fill('#contact-form textarea','  <b>Unexpected behavior</b>  ');
  await click('#contact-hint a');
  assert(await visible('#privacy'));
  await click('#privacy .faq-contact');
  assert.match(await page.inputValue('#contact-form textarea'),/Unexpected/);
  await click('#tab-features');
  await click('#tab-contact');
  await click('#contact-form button');
  await page.waitForFunction(()=>document.querySelector('#contact-status').innerText.includes('Couldn’t send'));
  assert.match(await page.inputValue('#contact-form textarea'),/Unexpected/);
  await go('/admin');
  assert.match(await page.innerText('#admin-status'),/Could not load/);
  await page.route('**/vendor/firebase.js', route => route.fulfill({
    contentType: 'application/javascript',
    body: `
      const user={emailVerified:true,providerData:[{providerId:'google.com'}],email:'harshal6805@gmail.com',getIdToken:async()=>'admin-token'}, room={status:'active',activeUsers:1,
        createdAt:new Date(),expiresAt:new Date(Date.now()+600000),ownerId:'owner'};
      const noop=()=>{};
      export const initializeApp=()=>({}),getFirestore=()=>({}),getStorage=noop,getAuth=()=>({currentUser:user,authStateReady:async()=>{}}),
        GoogleAuthProvider=noop,signInAnonymously=noop,signInWithPopup=noop,signInWithRedirect=noop,signOut=()=>window.sessionChange(null),
        getRedirectResult=async()=>null,onAuthStateChanged=(auth,cb)=>{window.sessionChange=cb;cb(user)},
        collection=(db,name)=>name,collectionGroup=collection,doc=(name)=>({name,id:'12345678901234567890'}),query=name=>name,
        Timestamp={fromDate:noop},where=noop,serverTimestamp=Date.now,
        runTransaction=async(db,run)=>run({get:async()=>({exists:()=>false}),set:(ref,value)=>{
          if(ref.name==='contactRequests')sessionStorage.setItem('contact',JSON.stringify(value));
        }}),deleteDoc=noop,
        Bytes=noop,writeBatch=noop,getDocsFromServer=async()=>({docs:[]}),getDocFromServer=noop,getDoc=noop,addDoc=noop,setDoc=noop,limit=noop,orderBy=noop,
        onSnapshot=(name,options,cb)=>{
          const contact=JSON.parse(sessionStorage.getItem('contact'));
          window.updateInbox=fields=>cb({metadata:{fromCache:false},docs:[{id:'12345678901234567890',data:()=>({...contact,...fields})}]});
          window.updateInbox({});
          return noop;
        },
        ref=noop,uploadBytesResumable=noop,getDownloadURL=noop,
        getDocs=async name=>{
          if(!['analyticsUsers','sessions','usageEvents'].includes(name))throw Error('Unexpected analytics source');
          const sessionId='Ab12Cd34Ef56Gh78Ij90';
          const events=[{kind:'file',fileSize:2048},{kind:'text'}].map(event=>({data:()=>({...event,sessionId,createdAt:new Date()})}));
          return {docs:name==='sessions'?[{id:sessionId,data:()=>({...room,roomCode:'K7M4XR'})}]:name==='usageEvents'?events:[]};
        },
        updateDoc=async (ref,value)=>Object.assign(room,value);
    `
  }));
  await go('/help#contact');
  await page.fill('#contact-form input','reader@example.org');
  await page.selectOption('#contact-form select','Bug report');
  await page.fill('#contact-form textarea','  <b>Unexpected behavior</b>  ');
  await click('#contact-form button');
  await page.waitForSelector('#contact-success');
  assert.match(await page.innerText('#contact-success'),/reader@example.org/);
  await go('/admin');
  for (const width of [320, 390, 780, 1024, 1440]) {
    await size(width, 760);
    const positions = () => page.evaluate(() => ['#tab-inbox','#admin-dashboard h1'].map(selector => {
      const {x,y} = [...document.querySelectorAll(selector)].find(el => el.offsetHeight).getBoundingClientRect();
      return [x,y];
    }));
    await click('#tab-overview');
    const overview = await positions();
    for (const tab of ['rooms','inbox']) {
      await click('#tab-' + tab);
      assert.deepEqual(await positions(),overview,'Admin heading and tabs should stay aligned at ' + width);
    }
  }
  await click('#tab-rooms');
  await page.fill('#room-search','k7m4xr');
  assert.equal(await page.innerText('#admin-recent-rooms td:first-child'),'K7M4XR');
  await page.fill('#room-search','');
  await click('[data-action=select]');
  assert.equal(await page.innerText('#room-title'),'Session ID Ab12Cd34Ef56Gh78Ij90');
  assert.equal(await page.innerText('#room-messages'),'1');
  assert.equal(await page.innerText('#room-files'),'1');
  assert.equal(await page.innerText('#room-volume'),'2.0 KB');
  page.once('dialog', dialog=>dialog.accept());
  await click('[data-manage=expire]');
  await page.waitForSelector('.room-status.expired');
  await page.selectOption('#room-filter','expired');
  assert.equal(await page.locator('tbody tr').count(),1);
  await page.selectOption('#room-filter','deleted');
  assert.equal(await page.locator('tbody tr').count(),0);
  await click('#tab-inbox');
  assert(await page.isHidden('#report-controls'));
  await click('.inbox-item summary');
  assert.equal(await page.innerText('.inbox-message'),'<b>Unexpected behavior</b>');
  await size(320,568);
  assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  await page.fill('#inbox textarea','Please retry.');
  await page.evaluate(()=>window.updateInbox({}));
  assert.equal(await page.inputValue('#inbox textarea'),'Please retry.');
  const requests=[];
  await page.route('**/api/contact-reply',route=>{
    requests.push([route.request().headers().authorization,route.request().postDataJSON()]);
    return route.fulfill(requests.length===1?{status:502,json:{error:'Please retry'}}:{json:{sent:true}});
  });
  await click('#inbox form button');
  await page.waitForFunction(()=>document.querySelector('.inbox-feedback').innerText==='Please retry');
  await page.evaluate(()=>window.updateInbox({reply:'Please retry.',attemptedAt:1700000000000}));
  assert(await page.locator('#inbox textarea').evaluate(n=>n.readOnly));
  assert(await visible('.inbox-confirm'));
  page.once('dialog', dialog=>dialog.dismiss());
  await click('#inbox form button');
  assert.equal(requests.length,1);
  page.once('dialog', dialog=>dialog.accept());
  await click('#inbox form button');
  await page.waitForFunction(()=>document.querySelector('.inbox-feedback').innerText==='Email sent.');
  assert.deepEqual(requests[0],['Bearer admin-token',{id:'12345678901234567890',reply:'Please retry.'}]);
  assert.deepEqual(requests[1],['Bearer admin-token',{...requests[0][1],action:'retry',previousAttempt:1700000000000}]);
  await page.evaluate(()=>window.updateInbox({reply:'Please retry.',emailId:'receipt',repliedAt:Date.now()}));
  assert.equal(await page.innerText('.inbox-state'),'Replied');
  assert(await page.isHidden('#inbox form'));
  await click('#admin-account summary');
  await click('#google-signout');
  assert.equal(await page.locator('.inbox-item').count(),0);
  // Load all real local cloud modules against the simulated SDK to check their imports.
  assert(await page.evaluate(async () => (await import('/js/cloud.js?check')).firebaseReady));
  assert.deepEqual(errors,[]);
  console.log('Offline recovery, themes, Help tabs, contact form, admin filters, inbox replies, retry and sign-out passed');
}

async function testLan(browser) {
  process.env.LOOPFLOW_HOST = '127.0.0.1';
  process.env.LOOPFLOW_PORT = '0';
  const {server} = await import('../server/lan-server.js');
  if (!server.listening) await require('node:events').once(server,'listening');
  const url = 'http://127.0.0.1:'+server.address().port;
  const host = await browser.newPage();
  const guest = await browser.newPage({serviceWorkers:'block',viewport:{width:360,height:640}});
  const errors = [];
  try {
    for (const page of [host,guest]) {
      page.setDefaultTimeout(5000);
      page.on('pageerror',e=>errors.push(e.message));
      await page.route('**/*',route=>new URL(route.request().url()).origin===url?route.continue():route.abort());
    }
    for (const oldPath of ['/about', '/about.html']) {
      await guest.goto(url + oldPath + '#faq');
      await guest.waitForSelector('#faq');
      assert.equal(guest.url(), url + '/help#faq');
    }
    const response=await host.request.post(url+'/api/rooms',{data:{lifetimeMinutes:10}});
    const {roomId}=await response.json();
    const chat=url+'/chat?mode=lan&room='+roomId;
    await host.goto(chat+'&creator=1');
    await host.waitForSelector('.room-empty');
    await host.waitForFunction(()=>!!navigator.serviceWorker.controller);
    await guest.goto(chat);
    await host.waitForFunction(()=>document.querySelector('#sidebar-device-count').textContent==='2 connected');
    const api = url + '/api/rooms/' + roomId;
    assert.equal((await fetch(api)).status,403);
    assert.equal((await fetch(api+'?join=1',{method:'POST'})).status,403);
    assert.equal((await guest.request.delete(api)).status(),403);
    assert.equal((await guest.request.post(api+'/clear')).status(),403);
    await host.fill('#room-message','First message');
    await host.click('#send-msg-btn');
    await guest.waitForSelector('.message-bubble');
    assert.equal(await guest.innerText('.message-bubble p'),'First message');
    server.closeAllConnections();
    await guest.waitForFunction(()=>document.querySelector('#chat-devices-count')?.textContent.includes('Reconnecting'));
    await host.fill('#room-message','During LAN reconnect');
    await host.click('#send-msg-btn');
    await guest.getByText('During LAN reconnect',{exact:true}).waitFor({timeout:10000});
    await guest.waitForFunction(()=>document.querySelector('#sidebar-device-count').textContent==='2 connected');
    await host.reload();
    await host.waitForSelector('.room-message-own');
    assert.deepEqual(await host.evaluate(async () => {
      await fetch('/api/health');
      const cachesByName = await Promise.all((await caches.keys()).map(name=>caches.open(name)));
      const keys = await Promise.all(cachesByName.map(cache=>cache.keys()));
      return keys.flat().map(req=>new URL(req.url).pathname).filter(p=>p.startsWith('/api/'));
    }), []);
    await host.waitForFunction(()=>document.querySelector('#sidebar-device-count').textContent==='2 connected');
    await guest.setInputFiles('#room-file',{name:'note.txt',mimeType:'text/plain',buffer:Buffer.from('hello')});
    await host.waitForSelector('#room-files a');
    const download=host.waitForEvent('download');
    await host.click('#room-files a');
    assert.equal(fs.readFileSync(await (await download).path(),'utf8'),'hello');
    await host.click('#clear-room-btn');
    await host.click('#modal-confirm-action');
    await guest.waitForSelector('.room-empty');
    await host.click('#chat-header-leave-btn');
    await host.click('#modal-confirm-action');
    await guest.waitForSelector('.room-closed-notice');
    assert.deepEqual(errors,[]);
    console.log('Two local clients passed LAN messaging, refresh, device count, upload, download, clear and close');
  } finally {
    await host.close();
    await guest.close();
    server.closeAllConnections();
    server.close();
  }
}

(async()=>{
  const executablePath = process.env.LOOPFLOW_TEST_BROWSER;
  const browser=await chromium.launch(executablePath ? {executablePath,headless:true} : {channel:'chrome',headless:true});
  try {
    await testBrowserToolbar(browser);
    await testPhone(browser);
    await run(browser);
    await testLan(browser);
  } finally { await browser.close(); }
})().catch(error=>{ console.error(error); process.exitCode=1; });
