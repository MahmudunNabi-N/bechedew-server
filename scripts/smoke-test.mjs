/**
 * Bechedaw API smoke test — run against a seeded local server.
 * Usage: node scripts/smoke-test.mjs [baseUrl]
 * Requires seeded accounts (npm run seed): buyer/seller/admin.
 */
const BASE = process.argv[2] ?? "http://localhost:5000";
let failures = 0;
function check(name, ok, extra = "") {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? ` — ${extra}` : ""}`);
  if (!ok) failures++;
}

async function req(path, { method = "GET", body, cookie, token } = {}) {
  const headers = { "Content-Type": "application/json", Origin: "http://localhost:3000" };
  if (cookie) headers.Cookie = cookie;
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${BASE}${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined, redirect: "manual" });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* html */ }
  const setCookies = typeof res.headers.getSetCookie === "function" ? res.headers.getSetCookie() : [res.headers.get("set-cookie") ?? ""];
  const cookieHeader = setCookies.map((c) => c.split(";")[0]).filter(Boolean).join("; ");
  return { status: res.status, json, text, headers: res.headers, setCookie: cookieHeader };
}

async function login(email, password) {
  const r = await req("/api/auth/sign-in/email", { method: "POST", body: { email, password } });
  const cookie = r.setCookie ?? "";
  const t = await req("/api/auth/token", { cookie });
  return { cookie, token: t.json?.token, loginStatus: r.status };
}

const health = await req("/health");
check("GET /health", health.status === 200 && health.json?.success === true);

const cats = await req("/api/categories");
check("GET /api/categories", cats.status === 200 && cats.json.data?.length >= 6, `${cats.json?.data?.length} categories`);

const featured = await req("/api/listings/featured");
check("GET /api/listings/featured", featured.status === 200 && Array.isArray(featured.json.data), `${featured.json?.data?.length} featured`);

const search = await req("/api/listings?page=1&limit=4&sort=price-asc");
check("GET /api/listings paginated search", search.status === 200 && search.json.data?.totalPages >= 1 && search.json.data?.results?.length <= 4,
  `total=${search.json?.data?.total} pages=${search.json?.data?.totalPages}`);
const prices = (search.json?.data?.results ?? []).map((l) => l.price);
check("price-asc sort order", prices.every((v, i) => i === 0 || v >= prices[i - 1]));

const assistant = await req("/api/assistant/chat", { method: "POST", body: { message: "Find a used iPhone under 45000 BDT in Dhaka", history: [] } });
check("POST /api/assistant/chat grounded", assistant.status === 200 && typeof assistant.json?.data?.reply === "string" && Array.isArray(assistant.json?.data?.listings),
  `${assistant.json?.data?.listings?.length} listings suggested`);

const buyer = await login("buyer@bechedaw.com", "Buyer123!");
check("buyer login + JWT", buyer.loginStatus === 200 && Boolean(buyer.token), buyer.token ? "token ok" : "no token");
const me = await req("/api/users/me", { token: buyer.token });
check("GET /api/users/me (JWT verified)", me.status === 200 && me.json.data?.email === "buyer@bechedaw.com", `role=${me.json?.data?.role}`);

const badToken = await req("/api/users/me", { token: "invalid.token.here" });
check("invalid JWT rejected", badToken.status === 401);

const firstListing = featured.json.data?.find((l) => l.status !== "sold") ?? search.json?.data?.results?.[0];
if (firstListing) {
  const order = await req("/api/orders", {
    method: "POST", token: buyer.token,
    body: { listingId: firstListing._id, shippingAddress: { fullName: "Smoke Buyer", phone: "01700000001", address: "Road 5, Dhanmondi", city: "Dhaka" } },
  });
  check("POST /api/orders (server price)", [200, 201].includes(order.status) && Math.abs(order.json.data.amount - firstListing.price) < 0.01,
    `amount=${order.json?.data?.amount} status=${order.status}`);
  if ([200, 201].includes(order.status)) {
    const pay = await req(`/api/orders/${order.json.data._id}/pay`, { method: "POST", token: buyer.token });
    if (pay.status === 200) {
      check("POST /api/orders/:id/pay -> Stripe Checkout URL", Boolean(pay.json?.data?.checkoutUrl),
        pay.json?.data?.checkoutUrl?.slice(0, 60));
    } else {
      // Without STRIPE_SECRET_KEY the endpoint must refuse honestly with 503.
      check("POST /api/orders/:id/pay -> 503 when Stripe unconfigured",
        pay.status === 503 && /STRIPE_SECRET_KEY/.test(pay.json?.message ?? ""),
        `status=${pay.status} msg=${pay.json?.message?.slice(0, 80)}`);
    }

    // --- Webhook verification (locally signed with the configured secret) ---
    const { createHmac } = await import("node:crypto");
    const WHSEC = process.env.STRIPE_WEBHOOK_SECRET ?? "whsec_bechedaw_local_test";
    const sign = (payload) => {
      const t = Math.floor(Date.now() / 1000);
      const v1 = createHmac("sha256", WHSEC).update(`${t}.${payload}`).digest("hex");
      return `t=${t},v1=${v1}`;
    };
    const postWebhook = async (payloadObj, signature) => {
      const payload = JSON.stringify(payloadObj);
      const res = await fetch(`${BASE}/api/payments/stripe/webhook`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(signature ? { "stripe-signature": signature } : {}) },
        body: payload,
      });
      return { status: res.status, json: await res.json().catch(() => null) };
    };

    const badSig = await postWebhook({ id: "evt_bad", type: "checkout.session.completed", data: { object: {} } }, "t=1,v1=deadbeef");
    check("webhook invalid signature rejected (400)", badSig.status === 400, `status=${badSig.status}`);

    // Fetch the pending payment created by the pay attempt, then deliver a
    // correctly signed checkout.session.completed for it.
    const detail = await req(`/api/orders/${order.json.data._id}`, { token: buyer.token });
    const pendingPayment = detail.json?.data?.payment;
    if (pendingPayment) {
      const event = {
        id: "evt_smoke_completed",
        type: "checkout.session.completed",
        data: {
          object: {
            id: "cs_test_smoke",
            object: "checkout.session",
            payment_status: "paid",
            amount_total: Math.round(order.json.data.amount * 100),
            currency: "bdt",
            payment_intent: "pi_test_smoke",
            metadata: { paymentId: String(pendingPayment._id), orderId: String(order.json.data._id), transactionId: pendingPayment.transactionId },
          },
        },
      };
      const payload = JSON.stringify(event);
      const r1 = await fetch(`${BASE}/api/payments/stripe/webhook`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "stripe-signature": sign(payload) },
        body: payload,
      });
      const j1 = await r1.json().catch(() => null);
      check("webhook checkout.session.completed accepted", r1.status === 200 && j1?.received === true, `status=${r1.status}`);

      const after = await req(`/api/orders/${order.json.data._id}`, { token: buyer.token });
      check("order marked paid only after webhook", after.json?.data?.order?.paymentStatus === "paid" && after.json?.data?.order?.status === "confirmed",
        `paymentStatus=${after.json?.data?.order?.paymentStatus} status=${after.json?.data?.order?.status}`);

      const r2 = await fetch(`${BASE}/api/payments/stripe/webhook`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "stripe-signature": sign(payload) },
        body: payload,
      });
      const after2 = await req(`/api/orders/${order.json.data._id}`, { token: buyer.token });
      check("duplicate webhook is idempotent", r2.status === 200 && after2.json?.data?.order?.paymentStatus === "paid",
        `status=${r2.status}`);
    } else {
      check("webhook flow prerequisites (pending payment record)", false, "no pending payment found");
    }
  }
} else {
  check("order creation prerequisites", false, "no listing available");
}

const admin = await login("admin@bechedaw.com", "Admin123!");
check("admin login", admin.loginStatus === 200 && Boolean(admin.token));
const analytics = await req("/api/analytics/admin", { token: admin.token });
check("GET /api/analytics/admin", analytics.status === 200 && analytics.json.data?.totals?.totalUsers >= 3,
  `users=${analytics.json?.data?.totals?.totalUsers} revenue=৳${analytics.json?.data?.totals?.totalRevenue}`);

const seller = await login("seller@bechedaw.com", "Seller123!");
const sellerAnalytics = await req("/api/analytics/seller", { token: seller.token });
check("GET /api/analytics/seller", sellerAnalytics.status === 200, `listings=${sellerAnalytics.json?.data?.totalListings}`);

const forbidden = await req("/api/analytics/admin", { token: seller.token });
check("seller blocked from admin analytics", forbidden.status === 403);

const notifications = await req("/api/notifications/unread-count", { token: buyer.token });
check("GET /api/notifications/unread-count", notifications.status === 200);

console.log(failures === 0 ? "\nALL CHECKS PASSED" : `\n${failures} CHECK(S) FAILED`);
process.exit(failures === 0 ? 0 : 1);
