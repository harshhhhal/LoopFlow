import test from 'node:test';
import assert from 'node:assert/strict';
import { fileBytes, filterRooms, formatBytes, roomState, summarizeRooms, timeline } from '../public/js/admin-report.js';

const start = new Date('2026-12-29T00:00:00Z');
const hour = 3600000;
const timestamp = ms => ({ toDate: () => new Date(start.getTime() + ms) });
const empty = { rooms: [], users: [], messages: [], files: [] };

test('each UTC hour opens exactly its rooms and counts each owner or tracked ID once', () => {
  const records = {
    ...empty,
    users: [{ id: 'a', firstSeenAt: timestamp(0) }],
    rooms: [
      { id: '123456', ownerId: 'a', createdAt: timestamp(0) },
      { id: '123457', ownerId: 'b', createdAt: timestamp(hour - 1) },
      { id: '123458', ownerId: 'b', createdAt: timestamp(hour) }
    ]
  };
  const { points } = timeline({ records, start, end: timestamp(2 * hour - 1).toDate() });
  assert.deepEqual(points.map(p => [p.rooms, p.users]), [[2, 2], [1, 1]]);
  const rooms = summarizeRooms(records);
  const ids = slice => filterRooms(rooms, { search: '123 45', slice }).map(room => room.id);
  assert.deepEqual(ids(points[0]), ['123457', '123456']);
  assert.deepEqual(ids(points[1]), ['123458']);
});

test('month boundaries count leap day and skip events outside the selected range', () => {
  const start = new Date('2024-01-31T00:00:00Z');
  const end = new Date('2024-06-02T23:59:59.999Z');
  const records = {
    ...empty,
    messages: [{ createdAt: '2024-02-29T23:59:59Z' }, { createdAt: '2024-03-01T00:00:00Z' }],
    files: [{ uploadedAt: end }, { uploadedAt: '2024-06-03T00:00:00Z' }]
  };
  const { points } = timeline({ records, start, end });
  assert.deepEqual(points.map(p => p.messages), [0, 1, 1, 0, 0, 0]);
  assert.equal(points.at(-1).files, 1);
});

test('an active room expires at the deadline without changing its stored status', () => {
  const room = Object.freeze({ id: '234567', status: 'active', expiresAt: timestamp(hour) });
  const deleted = { ...room, id: '345678', status: 'deleted' };
  const now = start.getTime() + hour;
  assert.equal(roomState(room, now - 1), 'active');
  assert.equal(roomState(room, now), 'expired');
  assert.equal(roomState(deleted, now), 'deleted');
  assert.deepEqual(filterRooms([room, deleted], { search: '', status: 'expired' }, now), [room]);
});

test('room activity excludes older uses of the code and sorts without changing the original list', () => {
  const roomId = '123456';
  const rooms = summarizeRooms({
    rooms: [{ id: roomId, createdAt: timestamp(0) }, { id: '123457', createdAt: timestamp(hour) }],
    messages: [{ roomId, createdAt: timestamp(-1) }, { roomId, createdAt: timestamp(0) }],
    files: [
      { roomId, uploadedAt: timestamp(-1), fileSize: 16 },
      { roomId, uploadedAt: timestamp(20), fileSize: 2048 },
      { roomId, uploadedAt: timestamp(30), fileSize: -1 }
    ]
  });
  assert.deepEqual(rooms.map(r => [r.messages, r.files, r.bytes]), [[0, 0, 0], [1, 2, 2048]]);
  for (const sort of ['oldest', 'messages', 'files', 'bytes']) {
    assert.equal(filterRooms(rooms, { search: '', sort })[0].id, roomId);
  }
  assert.equal(rooms[0].id, '123457');
  assert.equal(formatBytes(rooms[1].bytes), '2.0 KB');
  assert.equal(fileBytes('invalid'), 0);
});
