import test from 'node:test';
import assert from 'node:assert/strict';
import api from '../api/page-view.mjs';

test('The optional GA4 relay accepts only a fixed page and random tab ID', async t => {
  const origin = 'https://loopfloww.vercel.app';
  const client = crypto.randomUUID();
  const send = body => api.fetch(new Request(origin+'/api/page-view', {
    method:'POST', headers:{origin,'content-type':'application/json','x-forwarded-for':'192.0.2.1'},
    body:JSON.stringify(body)
  }));
  const previous = { GA4_MEASUREMENT_ID:process.env.GA4_MEASUREMENT_ID, GA4_API_SECRET:process.env.GA4_API_SECRET };
  t.after(() => {
    for (const [name,value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });
  process.env.GA4_MEASUREMENT_ID = 'G-TEST';
  process.env.GA4_API_SECRET = 'test-secret';
  const sent = [];
  t.mock.method(globalThis,'fetch', async (url, options) => {
    sent.push(options);
    return new Response(null,{status:204});
  });
  assert.equal((await send({page:'chat?room=123456',client})).status,400);
  assert.equal((await send({page:'home',client,email:'private'})).status,400);
  assert.equal((await send({page:'help',client:'123456'})).status,400);
  assert.equal((await send({page:'chat',client})).status,204);
  assert.equal(sent.length,1);
  assert.deepEqual(sent[0].headers,{'content-type':'application/json'});
  assert.deepEqual(JSON.parse(sent[0].body).events,[{name:'page_view',params:{page_location:origin+'/chat'}}]);
});
