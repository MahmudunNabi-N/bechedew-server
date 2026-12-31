import { env } from "../../config/env.js";
import { AppError } from "../../utils/errors.js";

/**
 * SSLCommerz integration.
 * - Uses real merchant credentials when SSLCOMMERZ_STORE_ID / SSLCOMMERZ_STORE_PASSWORD are set.
 * - In development without credentials, uses the public SSLCommerz sandbox
 *   (store: testbox) so the full redirect + server-side validation flow works end-to-end.
 * - In production without credentials it refuses to fake a payment.
 */
function creds() {
  const storeId = env.sslcommerz.storeId || (!env.isProd ? "testbox" : "");
  const storePassword = env.sslcommerz.storePassword || (!env.isProd ? "qwerty" : "");
  if (!storeId || !storePassword) {
    throw new AppError(
      "Payment gateway is not configured. Set SSLCOMMERZ_STORE_ID and SSLCOMMERZ_STORE_PASSWORD (see .env.example).",
      503,
    );
  }
  const base = env.sslcommerz.isSandbox || !env.sslcommerz.storeId
    ? "https://sandbox.sslcommerz.com"
    : "https://securepay.sslcommerz.com";
  return { storeId, storePassword, base };
}

export async function initiateSslcommerzPayment(input: {
  orderId: string;
  transactionId: string;
  amount: number;
  customerName: string;
  customerEmail: string;
  productName: string;
  shipping: { phone?: string; address?: string; city?: string };
}): Promise<{ gatewayUrl: string; gatewayResponse: unknown }> {
  const { storeId, storePassword, base } = creds();
  const root = env.serverUrl.replace(/\/$/, "");
  const body = new URLSearchParams({
    store_id: storeId,
    store_passwd: storePassword,
    total_amount: input.amount.toFixed(2),
    currency: "BDT",
    tran_id: input.transactionId,
    success_url: `${root}/api/payments/sslcommerz/success`,
    fail_url: `${root}/api/payments/sslcommerz/fail`,
    cancel_url: `${root}/api/payments/sslcommerz/cancel`,
    ipn_url: `${root}/api/payments/sslcommerz/ipn`,
    cus_name: input.customerName,
    cus_email: input.customerEmail,
    cus_phone: input.shipping.phone ?? "01700000000",
    cus_add1: input.shipping.address ?? "Dhaka, Bangladesh",
    cus_city: input.shipping.city ?? "Dhaka",
    cus_state: input.shipping.city ?? "Dhaka",
    cus_postcode: "1205",
    cus_country: "Bangladesh",
    ship_name: input.customerName,
    ship_add1: input.shipping.address ?? "Dhaka, Bangladesh",
    ship_city: input.shipping.city ?? "Dhaka",
    ship_state: input.shipping.city ?? "Dhaka",
    ship_postcode: "1205",
    ship_country: "Bangladesh",
    product_name: input.productName,
    product_category: "Marketplace",
    product_profile: "physical-goods",
    shipping_method: "Courier",
    num_of_item: "1",
    value_a: input.orderId,
  });
  const res = await fetch(`${base}/gwprocess/v4/api.php`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body,
  });
  const data: any = await res.json().catch(() => ({}));
  if (!data?.GatewayPageURL) {
    throw new AppError(`Payment gateway did not return a payment page: ${data?.failedreason ?? "unknown error"}`, 502);
  }
  return { gatewayUrl: data.GatewayPageURL, gatewayResponse: data };
}

/** Server-side validation of a completed transaction via SSLCommerz validation API. */
export async function validateSslcommerzTransaction(valId: string): Promise<{ valid: boolean; data: any }> {
  const { storeId, storePassword, base } = creds();
  const url = `${base}/validator/api/validationserverapi.php?val_id=${encodeURIComponent(valId)}&store_id=${storeId}&store_passwd=${storePassword}&format=json`;
  const res = await fetch(url);
  const data: any = await res.json().catch(() => ({}));
  const valid = data?.status === "VALID" || data?.status === "VALIDATED";
  return { valid, data };
}
