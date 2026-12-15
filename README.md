# Alcovia – Zero-Touch Onboarding & Engagement Engine

**Live:** <https://alcovia-engine-2zbr.onrender.com> (free tier: the first load can take ~50 s to wake). WhatsApp/SMS/email/Razorpay are mocked.

**Run locally:** `npm run setup && npm start` → <http://localhost:4000> (admin panel). Node 20+. **No database to install**: locally it uses an embedded real Postgres (PGlite); set `DATABASE_URL` to use any Postgres (e.g. Neon). `npm test` runs the suite.

**Demo:** *Simulators* → "Simulate successful payment" (delivered twice on purpose; only one student appears) → *Outbox* (click a message; links are clickable) → parent form → app link → "Open the app" → answer questions. The **fast-forward buttons** in the top bar (`+4h`, `→ next 8:00 AM`) show 4-hour reminders and quiet hours. Phone endings trigger failures: `9999` WhatsApp→SMS fallback, `5555` retries, `0000` invalid number.

**Design:** Node/TypeScript/Fastify + Postgres + React; one process runs API and worker.
- Stage is **derived** from an append-only `events` table (SQL view), never stored, so the panel can't drift from reality.
- **Idempotency is in the database** (unique keys on inbound events, students, jobs, notifications, milestones). Jobs use `SKIP LOCKED` + leases and run in one transaction each, so a crash re-runs them with identical, deduplicated effects. Messages go through a transactional outbox; provider calls carry an idempotency key.
- **Quiet hours** (IST arithmetic, server-timezone independent) are enforced on queueing *and* on dispatch.

**Assumptions:** student/parent details arrive in the Razorpay payment `notes`; one onboarding per (parent phone + student name). Default: 4 reminders, then one escalation to the CRO and automation for that step stops. "Installed" is detected as the app's first authenticated call (first login). Every message, including the welcome link, obeys quiet hours; admin "resend" can override. No LLM in the question decision path. Admin has no login unless `ADMIN_TOKEN` is set.
