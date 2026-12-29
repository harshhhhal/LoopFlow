import { timeline } from './admin-report.js';

const labels = { users: 'Users', rooms: 'Rooms', messages: 'Messages', files: 'Files' };
const chart = document.querySelector('#admin-trend-chart');
const seriesButtons = [...document.querySelectorAll('[data-series]')];
const styleButtons = [...document.querySelectorAll('[data-chart-type]')];
const detail = document.querySelector('#trend-detail');
const roomLink = document.querySelector('#trend-rooms');
let series = 'users';
let chartType = 'bars';
let selectedIndex = null;
let currentTimeline;

function selectPoint(index) {
  selectedIndex = index;
  const point = currentTimeline.points[index];
  for (const button of chart.querySelectorAll('button')) {
    const active = Number(button.dataset.index) === index;
    button.tabIndex = active ? 0 : -1;
    button.setAttribute('aria-pressed', String(active));
  }
  const value = point[series];
  const noun = value === 1 ? series.slice(0, -1) : series;
  const peak = value === Math.max(...currentTimeline.points.map(item => item[series]));
  const when = currentTimeline.unit === 'Hourly' ? point.label : point.period;
  document.querySelector('#trend-readout').textContent =
    `${peak ? 'Peak · ' : ''}${value.toLocaleString()} ${noun} · ${when}`;
  roomLink.hidden = !point.rooms;
  roomLink.querySelector('span').textContent = `${point.rooms.toLocaleString()} room${point.rooms === 1 ? '' : 's'} created`;
  detail.hidden = false;
}

export function selectedPeriod() {
  return currentTimeline?.points[selectedIndex];
}

function lineGraphic(points, ceiling) {
  const coords = points.map((point, i) =>
    `${(i + .5) * 100 / points.length},${100 - 100 * point[series] / ceiling}`);
  return `<svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true" class="trend-line">
    <defs><linearGradient id="trend-tint" x1="0" y1="0" x2="0" y2="1">
      <stop stop-color="currentColor" stop-opacity=".16"/>
      <stop offset="1" stop-color="currentColor" stop-opacity="0"/>
    </linearGradient></defs>
    <polygon points="${50 / points.length},100 ${coords.join(' ')} ${100 - 50 / points.length},100" fill="url(#trend-tint)"/>
    <polyline points="${coords.join(' ')}" fill="none" stroke="currentColor" stroke-width="2.5"
      stroke-linejoin="round" vector-effect="non-scaling-stroke"/>
  </svg>`;
}

function renderTrend() {
  document.querySelector('#trend-title').textContent = labels[series] + ' over time';
  if (!currentTimeline) return;
  const { unit, points } = currentTimeline;
  document.querySelector('#trend-unit').textContent = unit + ' · UTC';
  const max = Math.max(...points.map(point => point[series]));
  if (!max) {
    detail.hidden = true;
    selectedIndex = null;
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
    return `<button type="button" class="${position}" data-index="${i}" style="--height:${height}%"
      aria-label="${point.label} · ${point[series].toLocaleString()}">
      ${marked.has(i) ? `<span>${point.label}</span>` : ''}</button>`;
  });
  const line = chartType === 'line' ? lineGraphic(points, step * ticks) : '';
  chart.innerHTML = `<div class="plot">${grid.join('')}${line}<div class="bars" role="group"
    aria-label="${labels[series]} by period">${bars.join('')}</div></div>`;
  selectPoint(selectedIndex ?? points.findIndex(point => point[series] === max));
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
  selectedIndex = null;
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
    detail.hidden = true;
    document.querySelector('#trend-readout').textContent = '';
    roomLink.querySelector('span').textContent = '';
    chart.replaceChildren();
    document.querySelector('#admin-mix').replaceChildren();
    document.querySelector('#trend-unit').textContent = '';
  }
}

for (const button of seriesButtons) {
  button.addEventListener('click', () => {
    series = button.dataset.series;
    selectedIndex = null;
    for (const item of seriesButtons) item.setAttribute('aria-pressed', String(item === button));
    renderTrend();
  });
}

for (const button of styleButtons) {
  button.addEventListener('click', () => {
    chartType = button.dataset.chartType;
    for (const item of styleButtons) item.setAttribute('aria-pressed', String(item === button));
    renderTrend();
  });
}

chart.addEventListener('click', event => {
  const point = event.target.closest('[data-index]');
  if (point) selectPoint(Number(point.dataset.index));
});

chart.addEventListener('keydown', event => {
  const { target, key } = event;
  if (!target.matches('.bars button')) return;
  const next = { ArrowLeft: target.previousElementSibling, ArrowRight: target.nextElementSibling,
    Home: target.parentElement.firstElementChild, End: target.parentElement.lastElementChild }[key];
  if (next instanceof window.HTMLElement) {
    event.preventDefault();
    selectPoint(Number(next.dataset.index));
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
