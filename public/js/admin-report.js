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
    const from = cursor.getTime();
    if (unit === 'Monthly') cursor.setUTCMonth(cursor.getUTCMonth() + 1, 1);
    else cursor.setTime(cursor.getTime() + step);
    const until = cursor.getTime();
    const through = new Date(Math.min(end.getTime(), until - 1));
    const date = value => format(value, { day: 'numeric', month: 'short', year: 'numeric' });
    const period = unit === 'Hourly' ? date(start) + ' · ' + label + '–' + label.slice(0, 2) + ':59'
      : unit === 'Daily' ? date(through)
      : date(new Date(from)) + ' – ' + date(through);
    buckets.push({ label, period, from, until, ids: new Set(), rooms: 0, messages: 0, files: 0 });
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

export function fileBytes(value) {
  const bytes = Number(value);
  return Number.isSafeInteger(bytes) && bytes > 0 ? bytes : 0;
}

export function formatBytes(bytes) {
  if (!bytes) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const index = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  return (bytes / 1024 ** index).toFixed(index ? 1 : 0) + ' ' + units[index];
}

// A six-digit code can be reused. Ignore records from a previous room at that path.
export function summarizeRooms({ rooms, messages, files }) {
  const byId = new Map(rooms.map(room => [room.id, { ...room, messages: 0, files: 0, bytes: 0 }]));
  for (const message of messages) {
    const room = byId.get(message.roomId);
    if (room && asDate(message.createdAt) >= asDate(room.createdAt)) room.messages++;
  }
  for (const file of files) {
    const room = byId.get(file.roomId);
    if (room && asDate(file.uploadedAt) >= asDate(room.createdAt)) {
      room.files++;
      room.bytes += fileBytes(file.fileSize);
    }
  }
  return [...byId.values()].sort((a, b) => asDate(b.createdAt) - asDate(a.createdAt));
}

export function roomState(room, now = Date.now()) {
  if (room.status !== 'active') return room.status;
  const expiry = asDate(room.expiresAt);
  return expiry && expiry.getTime() <= now ? 'expired' : 'active';
}

export function filterRooms(rooms, { search, status, sort, slice }, now = Date.now()) {
  const term = search.replace(/\s/g, '');
  const code = term.toUpperCase();
  const matches = rooms.filter(room => {
    if (!room.id.includes(term) && !room.roomCode?.includes(code)) return false;
    if (status && roomState(room, now) !== status) return false;
    if (!slice) return true;
    const created = asDate(room.createdAt);
    return created >= slice.from && created < slice.until;
  });
  if (sort === 'oldest') matches.reverse();
  if (['messages', 'files', 'bytes'].includes(sort)) matches.sort((a, b) => b[sort] - a[sort]);
  return matches;
}
