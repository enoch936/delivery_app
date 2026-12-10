export type PaymentReturnResult = "success" | "cancelled";

export type PaymentReturnPageInput = Readonly<{
  result: PaymentReturnResult;
  orderNumber: string | null;
  orderId: string | null;
}>;

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => {
    switch (character) {
      case "&":
        return "&amp;";
      case "<":
        return "&lt;";
      case ">":
        return "&gt;";
      case '"':
        return "&quot;";
      default:
        return "&#39;";
    }
  });
}

/**
 * Renders the post-checkout landing page. It replaces the raw API/docs page the
 * provider used to redirect to, shows a clean confirmation, and hands the user
 * back to the mobile app with a deep link.
 */
export function renderPaymentReturnPage(input: PaymentReturnPageInput): string {
  const success = input.result === "success";
  const orderNumber = input.orderNumber ? escapeHtml(input.orderNumber) : null;
  const safeOrderId = input.orderId && /^[A-Za-z0-9-]{1,64}$/.test(input.orderId) ? input.orderId : null;
  const deepLink = [
    "deliveryapp://payment",
    `?result=${success ? "success" : "cancelled"}`,
    safeOrderId ? `&orderId=${encodeURIComponent(safeOrderId)}` : ""
  ].join("");
  const deepLinkScript = JSON.stringify(deepLink).replace(/</g, "\\u003c");
  const title = success ? "Payment received" : "Payment cancelled";
  const subtitle = success
    ? "Your order is confirmed. We are handing you back to the Delivery app."
    : "No charge was made. You can try again from the Delivery app.";
  const badge = success
    ? '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.2 4.2L19 7" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>'
    : '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 7l10 10M17 7L7 17" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/></svg>';

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="robots" content="noindex">
<meta name="theme-color" content="#1E2A24">
<title>${title} · Delivery</title>
<style>
  :root { color-scheme: dark; }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    min-height: 100dvh;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 24px;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    background: radial-gradient(120% 120% at 50% 0%, #2C3B32 0%, #1E2A24 55%, #16201B 100%);
    color: #EEF0E6;
  }
  main {
    width: 100%;
    max-width: 420px;
    padding: 32px 26px 26px;
    border-radius: 24px;
    background: rgba(255, 255, 255, 0.06);
    border: 1px solid rgba(238, 240, 230, 0.14);
    box-shadow: 0 24px 60px rgba(0, 0, 0, 0.35);
    text-align: center;
  }
  .badge {
    width: 68px;
    height: 68px;
    margin: 0 auto 20px;
    display: flex;
    align-items: center;
    justify-content: center;
    border-radius: 50%;
    background: ${success ? "rgba(136, 201, 163, 0.16)" : "rgba(232, 97, 61, 0.16)"};
    color: ${success ? "#88C9A3" : "#F08A6E"};
  }
  .badge svg { width: 34px; height: 34px; }
  h1 { margin: 0 0 10px; font-size: 24px; font-weight: 800; letter-spacing: -0.02em; }
  .sub { margin: 0 0 18px; color: #B7C1B8; font-size: 14px; line-height: 1.55; }
  .order {
    display: inline-block;
    margin-bottom: 24px;
    padding: 8px 14px;
    border-radius: 999px;
    background: rgba(238, 240, 230, 0.08);
    color: #DDE3D8;
    font-size: 13px;
    letter-spacing: 0.02em;
  }
  .order strong { color: #EEF0E6; font-weight: 700; }
  .button {
    display: block;
    width: 100%;
    padding: 15px 18px;
    border-radius: 14px;
    background: ${success ? "#88C9A3" : "#EEF0E6"};
    color: #1E2A24;
    font-size: 15px;
    font-weight: 800;
    text-decoration: none;
    letter-spacing: 0.01em;
  }
  .button:active { opacity: 0.85; }
  .hint { margin: 16px 0 0; color: #8B968D; font-size: 12px; }
</style>
</head>
<body>
<main>
  <div class="badge">${badge}</div>
  <h1>${title}</h1>
  <p class="sub">${subtitle}</p>
  ${orderNumber ? `<div class="order">Order <strong>${orderNumber}</strong></div>` : ""}
  <a id="open" class="button" href="${escapeHtml(deepLink)}">Return to app</a>
  <p class="hint">Returning to the Delivery app…</p>
</main>
<script>
  (function () {
    var target = ${deepLinkScript};
    var timer = setTimeout(function () { window.location.href = target; }, 900);
    document.getElementById("open").addEventListener("click", function (event) {
      event.preventDefault();
      clearTimeout(timer);
      window.location.href = target;
    });
  })();
</script>
</body>
</html>`;
}
