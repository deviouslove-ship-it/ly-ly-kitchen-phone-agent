import { createVercelServer } from '../../src/vercel.js';

// Vercel owns the listener. The server validates the exact public webhook URL.
export default createVercelServer(process.env).server;
