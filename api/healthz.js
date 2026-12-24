import { neon } from '@neondatabase/serverless';
import { vercelHealth } from '../src/vercel.js';

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-LyLy-Release', 'kitchen-dialogue-20261224');
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    return res.status(405).json({ ok: false });
  }
  const status = vercelHealth(process.env);
  if (!status.ok) return res.status(503).json(status);
  try {
    const sql = neon(process.env.DATABASE_URL.trim(), { fetchOptions: { signal: AbortSignal.timeout(5000) } });
    await sql`SELECT code, revision, visit_date, visit_time, party, guest_name, phone FROM kitchen_bookings LIMIT 0`;
    return res.status(200).json(status);
  } catch {
    return res.status(503).json({ ...status, ok: false, error: 'database_unavailable' });
  }
}
