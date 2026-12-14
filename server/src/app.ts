import type { Db } from './db.js';
import type { Clock } from './clock.js';

export interface App {
  db: Db;
  clock: Clock;
  baseUrl: string;          // public URL used inside links we send
  webhookSecret: string;    // Razorpay webhook secret (HMAC)
}
