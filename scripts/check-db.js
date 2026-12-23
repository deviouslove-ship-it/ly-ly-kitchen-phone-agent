import assert from 'node:assert/strict';
import { randomInt } from 'node:crypto';
import { createBookings } from '../src/bookings.js';

// Use an unoccupied far-future demo slot, never change a pre-existing row.
async function check() {
  const a = createBookings(process.env.DATABASE_URL);
  const b = createBookings(process.env.DATABASE_URL);
  const date = new Date(Date.UTC(2090, 0, randomInt(1, 3400))).toISOString().slice(0, 10);
  const draft = { date, time: '18:00', party: 16, name: 'Test Only', phone: '2025550142' };
  const later = { ...draft, time: '19:00' };
  assert.equal(await a.used(draft), 0);
  assert.equal(await a.used(later), 0);
  const results = await Promise.all([a.save(draft, null, 16), b.save(draft, null, 16)]);
  const created = results.flatMap(r => r.booking ?? []);
  try {
    assert.equal(created.length, 1);
    assert.equal(results.find(r => !r.booking).free, 0);
    const first = created[0];
    assert.equal(await b.find(first.code, '2025550100'), undefined);
    const loaded = await b.find(first.code, draft.phone);
    assert.deepEqual(loaded, first);
    const moved = (await b.save(later, loaded, 16)).booking;
    created.push(moved);
    assert.equal(moved.code, first.code);
    assert.equal(await a.used(draft), 0);
    assert.equal(await a.used(later), 16);
    assert.equal((await a.save(draft, first, 16)).stale, true);
    assert.equal(await a.cancel(first), false);
    assert.equal(await a.cancel(moved), true);
    assert.equal(await b.find(first.code, draft.phone), undefined);
    assert.equal(await b.used(later), 0);
    console.log('PASS: concurrent capacity, cross-client lookup, edit, stale change rejection and cancellation.');
  } finally {
    for (const row of created) if (row) await a.cancel(row);
  }
}

check().catch(error => {
  console.error('Database check failed:', error.code || error.name);
  process.exitCode = 1;
});
