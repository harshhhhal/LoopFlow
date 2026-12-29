const labels = { users: 'Users', rooms: 'Rooms', messages: 'Messages', files: 'Files' };
const day = 86400000;
const format = (date, options) => date.toLocaleString('en-GB', { timeZone: 'UTC', ...options });

export function asDate(value) {
  if (value == null) return null;
  const date = value.toDate ? value.toDate() :
    value.seconds != null ? new Date(value.seconds * 1000) : new Date(value);
  return Number.isFinite(date.getTime()) ? date : null;
}

// Group dates in UTC so a local time offset can't move a point across the filter boundary.
export function timeline({ records, start, end }) {
  const days = Math.floor((end - start) / day) + 1;
  const unit = days === 1 ? 'Hourly' : days <= 45 ? 'Daily' : days <= 120 ? 'Weekly' : 'Monthly';
  const step = unit === 'Hourly' ? day / 24 : unit === 'Weekly' ? 7 * day : day;
  const cursor = new Date(start);
  const buckets = [];
  while (cursor <= end) {
    const label = unit === 'Hourly' ? format(cursor, { hour: '2-digit', minute: '2-digit' }) :
      unit === 'Monthly' ? format(cursor, { month: 'short', year: '2-digit' }) :
      format(cursor, { day: 'numeric', month: 'short' });
    buckets.push({ label, ids: new Set(), rooms: 0, messages: 0, files: 0 });
    if (unit === 'Monthly') cursor.setUTCMonth(cursor.getUTCMonth() + 1, 1);
    else cursor.setTime(cursor.getTime() + step);
  }
  function bucket(value) {
    const date = asDate(value);
    if (!date || date < start || date > end) return null;
    const index = unit === 'Monthly'
      ? 12 * (date.getUTCFullYear() - start.getUTCFullYear()) + date.getUTCMonth() - start.getUTCMonth()
      : Math.floor((date - start) / step);
    return buckets[index];
  }
  for (const user of records.users) bucket(user.firstSeenAt)?.ids.add(user.id);
  for (const room of records.rooms) {
    const point = bucket(room.createdAt);
    if (!point) continue;
    point.rooms++;
    if (room.ownerId) point.ids.add(room.ownerId);
  }
  for (const type of ['messages', 'files']) {
    for (const record of records[type]) {
      const point = bucket(type === 'files' ? record.uploadedAt : record.createdAt);
      if (point) point[type]++;
    }
  }
  return {
    unit,
    points: buckets.map(({ ids, ...point }) => ({ ...point, users: ids.size }))
  };
}

const chart = document.querySelector('#admin-trend-chart');
const seriesButtons = [...document.querySelectorAll('[data-series]')];
let series = 'users';
let currentTimeline;

function renderTrend() {
  document.querySelector('#trend-title').textContent = labels[series] + ' over time';
  if (!currentTimeline) return;
  const { unit, points } = currentTimeline;
  document.querySelector('#trend-unit').textContent = unit + ' · UTC';
  const max = Math.max(...points.map(point => point[series]));
  if (!max) {
    chart.innerHTML = '<p class="empty">No ' + labels[series].toLowerCase() + ' in this period.</p>';
    return;
  }
  const ticks = Math.min(4, max);
  const step = Math.ceil(max / ticks);
  const scale = new Intl.NumberFormat('en', { notation: 'compact' });
  const grid = Array.from({ length: ticks + 1 }, (_, i) =>
    `<div class="gridline" style="bottom:${100 * i / ticks}%" aria-hidden="true"><span>${scale.format(i * step)}</span></div>`
  );
  const last = points.length - 1;
  const labelCount = Math.min(last, chart.clientWidth < 300 ? 2 : chart.clientWidth < 460 ? 3 : 5);
  const marked = new Set([0, last]);
  for (let i = 1; i < labelCount; i++) marked.add(Math.round(i * last / labelCount));

  const bars = points.map((point, i) => {
    const height = 100 * point[series] / (step * ticks);
    const position = i < last * .25 ? 'start' : i > last * .75 ? 'end' : '';
    return `<button type="button" class="${position}" style="--height:${height}%"
      tabindex="${i === 0 ? 0 : -1}" aria-label="${point.label} · ${point[series].toLocaleString()}">
      ${marked.has(i) ? `<span>${point.label}</span>` : ''}</button>`;
  });
  chart.innerHTML = `<div class="plot">${grid.join('')}<div class="bars" role="group"
    aria-label="${labels[series]} by period">${bars.join('')}</div></div>`;
}

function renderMix(totals) {
  const items = [['messages', totals.messagesExchanged], ['files', totals.filesTransferred], ['rooms', totals.roomsCreated]];
  const total = items.reduce((sum, [, value]) => sum + value, 0);
  let end = 0;
  const stops = [];
  const rows = items.map(([key, value]) => {
    const percent = total ? 100 * value / total : 0;
    stops.push(`var(--${key}) ${end}% ${end + percent}%`);
    end += percent;
    return `<div class="mix-key" style="--key:var(--${key})">${labels[key]}
      <strong>${value.toLocaleString()}</strong><small>${Math.round(percent)}%</small></div>`;
  });
  const ring = total ? `conic-gradient(${stops.join(',')})` : 'var(--surface-3)';
  document.querySelector('#admin-mix').innerHTML = `
    <div class="mix-ring" style="background:${ring}"><div><strong>${total.toLocaleString()}</strong>Events</div></div>
    ${rows.join('')}`;
}

export function renderCharts(data) {
  currentTimeline = data ? timeline(data) : null;
  for (const button of seriesButtons) {
    button.querySelector('.sparkline')?.remove();
    const values = currentTimeline?.points.map(point => point[button.dataset.series]);
    if (!values || values.length < 2 || !values.some(Boolean)) continue;
    const peak = Math.max(...values);
    const line = values.map((value, i) => `${i * 80 / (values.length - 1)},${27 - value / peak * 24}`).join(' ');
    button.insertAdjacentHTML('beforeend', `<svg class="sparkline" aria-hidden="true" viewBox="0 0 80 30" fill="none">
      <polyline points="${line}" stroke="currentColor" stroke-linejoin="round" stroke-width="1.8"/></svg>`);
  }
  if (data) {
    renderTrend();
    renderMix(data.totals);
  } else {
    chart.replaceChildren();
    document.querySelector('#admin-mix').replaceChildren();
    document.querySelector('#trend-unit').textContent = '';
  }
}

for (const button of seriesButtons) {
  button.addEventListener('click', () => {
    series = button.dataset.series;
    for (const item of seriesButtons) item.setAttribute('aria-pressed', String(item === button));
    renderTrend();
  });
}

chart.addEventListener('keydown', event => {
  const { target, key } = event;
  if (!target.matches('.bars button')) return;
  const next = { ArrowLeft: target.previousElementSibling, ArrowRight: target.nextElementSibling,
    Home: target.parentElement.firstElementChild, End: target.parentElement.lastElementChild }[key];
  if (next instanceof window.HTMLElement) {
    event.preventDefault();
    target.tabIndex = -1;
    next.tabIndex = 0;
    next.focus();
  }
});

let lastWidth;
new ResizeObserver(([entry]) => {
  const width = entry.contentRect.width;
  if (!width || width === lastWidth) return;
  lastWidth = width;
  renderTrend();
}).observe(chart);
