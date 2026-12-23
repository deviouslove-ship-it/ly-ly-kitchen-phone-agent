import { randomInt } from 'node:crypto';
import { neon } from '@neondatabase/serverless';

export function createBookings(databaseUrl) {
  const sql = neon(databaseUrl);

  async function find(code, phone) {
    const [row] = await sql`
      SELECT code, revision, visit_date::text AS date, to_char(visit_time, 'HH24:MI') AS time,
             party, guest_name AS name, phone
      FROM kitchen_bookings
      WHERE code = ${code} AND phone = ${phone}
        AND visit_date >= (now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date`;
    return row;
  }

  function occupancy({ date, time }, skipCode) {
    return sql`SELECT coalesce(sum(party), 0)::int AS used FROM kitchen_bookings
               WHERE visit_date = ${date} AND visit_time = ${time}
                 AND code IS DISTINCT FROM ${skipCode ?? null}`;
  }

  async function used(draft, skipCode) {
    const [row] = await occupancy(draft, skipCode);
    return row.used;
  }

  async function save(draft, saved, capacity) {
    const { date, time, name, party, phone } = draft;
    // The lock and capacity check are separate statements so a waiter sees the
    // previous writer's commit under READ COMMITTED, even on another instance.
    for (let attempt = 0; attempt < 3; attempt++) {
      const code = saved?.code ?? String(randomInt(100000, 1000000));
      const fits = sql`(${occupancy(draft, saved?.code)}) + ${party} <= ${capacity}`;
      const future = sql`${date}::date + ${time}::time > clock_timestamp() AT TIME ZONE 'Asia/Ho_Chi_Minh'`;
      const write = saved
        ? sql`UPDATE kitchen_bookings SET visit_date = ${date}, visit_time = ${time}, party = ${party},
                guest_name = ${name}, phone = ${phone}, revision = gen_random_uuid()
              WHERE code = ${code} AND revision = ${saved.revision} AND ${fits} AND ${future}
              RETURNING revision`
        : sql`INSERT INTO kitchen_bookings (code, visit_date, visit_time, party, guest_name, phone)
              SELECT ${code}, ${date}::date, ${time}::time, ${party}::smallint, ${name}, ${phone}
              WHERE ${fits} AND ${future} ON CONFLICT (code) DO NOTHING RETURNING revision`;
      const [, , [row], [check]] = await sql.transaction([
        sql`SELECT pg_advisory_xact_lock(hashtext(${date + 'T' + time}))`,
        sql`DELETE FROM kitchen_bookings WHERE visit_date < (now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date`,
        write,
        sql`SELECT ${future} AS future, (${occupancy(draft, saved?.code)}) AS used`,
      ], { isolationLevel: 'ReadCommitted' });
      if (row) return { booking: { ...draft, code, revision: row.revision } };
      if (!check.future) return { expired: true };
      if (check.used + party > capacity) return { free: capacity - check.used };
      if (saved) return { stale: true };
      // A randomly generated six-digit code was taken. Retry with a new code.
    }
    throw new Error('booking_code_unavailable');
  }

  async function cancel({ code, revision }) {
    const rows = await sql`DELETE FROM kitchen_bookings
      WHERE code = ${code} AND revision = ${revision} RETURNING code`;
    return rows.length === 1;
  }

  return { find, used, save, cancel };
}
