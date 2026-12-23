import { neon } from '@neondatabase/serverless';

try {
  const sql = neon(process.env.DATABASE_URL);
  await sql.transaction([
    sql`CREATE TABLE IF NOT EXISTS kitchen_bookings (
      code text PRIMARY KEY CHECK (code ~ '^[0-9]{6}$'),
      revision uuid NOT NULL DEFAULT gen_random_uuid(),
      visit_date date NOT NULL,
      visit_time time NOT NULL CHECK (visit_time >= time '11:00' AND visit_time <= time '21:00'
        AND extract(minute FROM visit_time) = 0 AND extract(second FROM visit_time) = 0),
      party smallint NOT NULL CHECK (party BETWEEN 1 AND 16),
      guest_name text NOT NULL CHECK (length(guest_name) BETWEEN 1 AND 50),
      phone text NOT NULL CHECK (phone ~ '^[0-9]{8,15}$')
    )`,
    sql`CREATE INDEX IF NOT EXISTS kitchen_bookings_slot ON kitchen_bookings (visit_date, visit_time)`,
  ]);
  console.log('Reservation schema ready.');
} catch (error) {
  console.error('Could not initialize reservation schema:', error.code || 'check DATABASE_URL and database permissions');
  process.exitCode = 1;
}
