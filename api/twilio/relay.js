import { createVercelServer } from '../../src/vercel.js';

// Export an http.Server so Vercel can deliver WebSocket upgrade events.
export default createVercelServer(process.env).server;
