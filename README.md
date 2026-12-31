# Bechedaw.com — Server (API)

Backend for **Bechedaw.com**, a trusted community marketplace for pre-owned products in Bangladesh.
Node.js + Express + TypeScript + MongoDB (Mongoose + official driver) + Better Auth (JWT/JWKS) + Stripe Checkout + Google Gemini.

- Client repository: https://github.com/MahmudunNabi-N/bechedew-client-
- Live client URL: _deployed on Vercel — set after deployment (see Deployment below)_
- Server URL (local): `http://localhost:5000` · Health: `GET /health`

## Features

- **Auth & RBAC** — Better Auth (email/password, MongoDB adapter, JWT plugin). JWTs are verified server-side via **JWKS** (`jose`), never by trusting decoded payloads. Roles: `admin | user | seller`, seller approval workflow, banned-user restrictions, IDOR-safe ownership checks.
- **8 collections** — `users`, `categories`, `listings`, `orders`, `payments`, `reviews`, `sellerApplications`, `notifications` — with indexes, timestamps and references.
- **Advanced search** — MongoDB queries for text, category, price range, condition, location + sort (price/newest/popular) + pagination (`page, limit, total, totalPages, results`).
- **Orders & payments** — Server-side pricing, Stripe Checkout Sessions, **signature-verified Stripe webhooks** (raw-body verification, amount/currency checks), idempotent/atomic transitions, unique transaction IDs + stored Checkout Session/PaymentIntent IDs, separate payment/order statuses, admin refunds (creates a real Stripe Refund when a PaymentIntent is on file).
- **Reviews & wishlist** — Delivered-order-only reviews, one per order (DB unique); wishlist persisted in MongoDB.
- **Seller applications** — Pending → admin approve/reject → seller role + notifications.
- **Notifications** — DB-backed with unread counts, mark read/all.
- **Analytics** — Aggregation pipelines (`$match/$group/$lookup/$sort/$dateToString`): admin totals, monthly listing/order/revenue trends, status distribution, category popularity, seller approval trends, per-seller revenue.
- **AI assistant** — Gemini (backend-only key) grounded strictly in live MongoDB listings; heuristic budget/location/condition parsing fallback; never invents products.
- **Hardening** — Helmet, CORS allowlist, rate limiting (global + stricter assistant limit), Zod validation, centralized errors, graceful shutdown, `.env.example`.

## Tech stack & packages

Express 4, TypeScript (NodeNext ESM), Mongoose 8, mongodb driver 6, better-auth, jose, zod, cors, helmet, express-rate-limit, dotenv, @google/genai, mongodb-memory-server (dev fallback), tsx.

## Architecture

```
src/
├── config/        env.ts, db.ts (mongoose + driver, dev in-memory fallback)
├── models/        index.ts — all 8 collections + indexes
├── modules/       auth, users, categories, listings, orders, payments,
│                  reviews, sellers, notifications, analytics, assistant
├── middleware/    auth.ts (JWKS verify + roles), validate.ts, errorHandler.ts
├── utils/         errors.ts, notify.ts
├── types/         Express request augmentation
├── app.ts         Better Auth mount (/api/auth/*) + API routes
└── server.ts      boot + graceful shutdown
scripts/seed.ts    idempotent admin + demo data
```

## Quick start

```bash
npm install
cp .env.example .env   # fill values (see below)
npm run seed           # admin + categories + sample listings (idempotent)
npm run dev            # http://localhost:5000
```

> **No MongoDB installed locally?** In development, if `MONGODB_URI` is unset the server starts a
> `mongodb-memory-server` instance with a persistent data folder (`.local-mongo/`), so `npm run seed`
> and `npm run dev` share data. In production `MONGODB_URI` is required.

## Environment variables

| Variable | Required | Notes |
|---|---|---|
| `PORT` | no | default 5000 |
| `NODE_ENV` | prod | `production` enforces required vars |
| `CLIENT_URL` | yes (prod) | CORS + redirects, e.g. your Vercel URL |
| `SERVER_URL` / `BETTER_AUTH_URL` | yes (prod) | Public server URL (JWKS issuer + payment callbacks) |
| `MONGODB_URI` | yes (prod) | MongoDB Atlas connection string |
| `BETTER_AUTH_SECRET` | yes (prod) | ≥32 chars |
| `ADMIN_EMAIL` / `ADMIN_PASSWORD` / `ADMIN_NAME` | seed | Admin created by `npm run seed`; never overwrite existing admin password |
| `GEMINI_API_KEY`, `GEMINI_MODEL` | optional | Without a key the assistant still searches MongoDB and replies with grounded templates |
| `STRIPE_SECRET_KEY` | payments | `sk_test_...` (test) / `sk_live_...` (prod) from Stripe Dashboard → Developers → API keys. Without it, `POST /api/orders/:id/pay` returns an honest 503 (payments are never simulated) |
| `STRIPE_WEBHOOK_SECRET` | webhooks | `whsec_...` — locally from `stripe listen` (see below); in production from your webhook endpoint's signing secret |
| `STRIPE_CURRENCY` | no | Default `bdt` |
| `GOOGLE_CLIENT_ID/SECRET` | optional | Enables Google OAuth when set |

Get a Gemini key at https://aistudio.google.com/apikey · Stripe docs: https://docs.stripe.com

## Test accounts (created by `npm run seed`)

| Role | Email | Password |
|---|---|---|
| Admin | value of `ADMIN_EMAIL` (default `admin@bechedaw.com`) | value of `ADMIN_PASSWORD` (default dev: `Admin123!`) |
| Seller (approved) | `seller@bechedaw.com` | `Seller123!` |
| Buyer | `buyer@bechedaw.com` | `Buyer123!` |

## Stripe integration & payment testing

**Architecture:** `POST /api/orders/:id/pay` (authenticated buyer) re-reads the price from MongoDB, stores a pending `payments` record (unique `transactionId`), creates a Stripe **Checkout Session** (`mode: payment`, amount in minor units, `metadata: {orderId, paymentId, transactionId}`), saves the Session/PaymentIntent IDs, and returns `{checkoutUrl}`. The browser is redirected to Stripe-hosted Checkout. Orders are marked paid **only** by `POST /api/payments/stripe/webhook` after signature verification (`STRIPE_WEBHOOK_SECRET`, raw body mounted before `express.json()`), amount/currency checks, and idempotent conditional updates (`paid` + `confirmed` + listing `sold`). Duplicate deliveries are harmless; `checkout.session.expired` / `payment_intent.payment_failed` mark the attempt `failed`.

**Test mode setup**
1. Create a free Stripe account → Dashboard → **Developers → API keys** → copy the test secret key (`sk_test_...`) into `STRIPE_SECRET_KEY`.
2. Local webhook secret: install the [Stripe CLI](https://docs.stripe.com/stripe-cli), run `stripe login`, then:
   `stripe listen --forward-to localhost:5000/api/payments/stripe/webhook`
   Copy the printed `whsec_...` into `STRIPE_WEBHOOK_SECRET` and restart the server.
3. Login as buyer → open a seeded listing → **Buy Now** → pay with test card **4242 4242 4242 4242** (any future expiry/CVC). Stripe redirects to `/checkout/success`; the webhook confirms the order (check My Orders + Admin → Transactions for Session/PaymentIntent IDs).

**Production webhook:** Stripe Dashboard → Developers → Webhooks → Add endpoint → URL `https://YOUR-SERVER/api/payments/stripe/webhook`, events `checkout.session.completed`, `checkout.session.expired`, `checkout.session.async_payment_succeeded`, `payment_intent.payment_failed` → copy its signing secret into `STRIPE_WEBHOOK_SECRET`, and set live keys (`sk_live_...`, `STRIPE_CURRENCY=bdt`).

**Automated verification:** `node scripts/smoke-test.mjs` covers health/search/auth/orders, the honest 503 when Stripe is unconfigured, invalid-signature rejection (400), a correctly-signed `checkout.session.completed` marking the order paid, and duplicate-delivery idempotency.

**Security guarantees:** frontend amounts are never trusted (price re-read from MongoDB), success is never inferred from the browser redirect, transaction IDs are unique, concurrent callbacks can't double-confirm.

## Scripts

- `npm run dev` — tsx watch
- `npm run build` — `tsc` to `dist/`
- `npm run start` — production Node
- `npm run seed` — idempotent demo/admin seed
- `npm run typecheck`

## Deployment (Render)

1. Push to GitHub (`main`), create a **Render Web Service** from the server repo.
2. Build: `npm install && npm run build` · Start: `npm start` · Node ≥ 20.
3. Set env vars above (`CLIENT_URL` = Vercel URL, `SERVER_URL`/`BETTER_AUTH_URL` = Render URL, Atlas `MONGODB_URI`, live Stripe keys `sk_live_...` + webhook endpoint secret, `GEMINI_API_KEY`).
4. Run `npm run seed` once (Render shell / local with prod env) to create the admin.
5. Verify `/health`, CORS from the client origin, and a sandbox→live payment round trip.

## API overview

`/api/auth/*` (Better Auth) · `/api/users` (me, wishlist, admin) · `/api/categories` ·
`/api/listings` (search, featured, mine, admin, moderate) · `/api/orders` (create, pay, ship/deliver/cancel, refund) ·
`/api/payments` (Stripe webhook + admin transactions) · `/api/reviews` · `/api/sellers` (apply, admin) ·
`/api/notifications` · `/api/analytics` (admin, seller) · `/api/assistant/chat`
