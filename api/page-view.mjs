// A fixed page-view schema keeps third-party scripts out of the app.
const pages = { home: '/', chat: '/chat', help: '/help' };
const origin = 'https://loopfloww.vercel.app';
const empty = status => new Response(null, { status });

export default {
  async fetch(request) {
    if (request.method !== 'POST' || request.headers.get('origin') !== origin ||
        request.headers.get('content-type') !== 'application/json') return empty(403);
    const data = await request.json().catch(() => null);
    if (typeof data?.page !== 'string' || !Object.hasOwn(pages, data.page) ||
        typeof data.client !== 'string' || !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(data.client) ||
        Object.keys(data).length !== 2) return empty(400);
    const { GA4_MEASUREMENT_ID, GA4_API_SECRET } = process.env;
    if (!GA4_MEASUREMENT_ID || !GA4_API_SECRET) return empty(503);
    const params = new URLSearchParams({ measurement_id: GA4_MEASUREMENT_ID, api_secret: GA4_API_SECRET });
    try {
      const result = await fetch('https://www.google-analytics.com/mp/collect?' + params, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        signal: AbortSignal.timeout(5000), redirect: 'error',
        body: JSON.stringify({
          client_id: data.client,
          consent: { ad_user_data: 'DENIED', ad_personalization: 'DENIED' },
          events: [{ name: 'page_view', params: { page_location: origin + pages[data.page] } }]
        })
      });
      return empty(result.ok ? 204 : 502);
    } catch { return empty(502); }
  }
};
