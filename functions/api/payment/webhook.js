
export async function onRequestPost({ request, env }) {
  try {
    if (!env.RAZORPAY_WEBHOOK_SECRET || !env.DB) {
      return Response.json(
        { error: "Webhook is not configured." },
        { status: 503 }
      );
    }

    const signature =
      request.headers.get("x-razorpay-signature") || "";

    if (!/^[a-f0-9]{64}$/i.test(signature)) {
      return Response.json(
        { error: "Invalid webhook signature." },
        { status: 400 }
      );
    }

    const rawBody = await request.text();

    const key = await crypto.subtle.importKey(
      "raw",
      new TextEncoder().encode(env.RAZORPAY_WEBHOOK_SECRET),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"]
    );

    const signed = await crypto.subtle.sign(
      "HMAC",
      key,
      new TextEncoder().encode(rawBody)
    );

    const expected = Array.from(new Uint8Array(signed))
      .map(b => b.toString(16).padStart(2, "0"))
      .join("");

    let difference = 0;

    for (let i = 0; i < expected.length; i++) {
      difference |=
        expected.charCodeAt(i) ^
        signature.toLowerCase().charCodeAt(i);
    }

    if (difference !== 0) {
      return Response.json(
        { error: "Webhook signature verification failed." },
        { status: 400 }
      );
    }

    let event;

    try {
      event = JSON.parse(rawBody);
    } catch {
      return Response.json(
        { error: "Invalid webhook payload." },
        { status: 400 }
      );
    }

    if (event.event !== "payment.captured") {
      return Response.json({
        received: true,
        ignored: true
      });
    }

    const payment = event.payload?.payment?.entity;

    if (
      !payment ||
      typeof payment.id !== "string" ||
      typeof payment.order_id !== "string" ||
      payment.status !== "captured" ||
      !Number.isSafeInteger(payment.amount) ||
      payment.amount <= 0 ||
      payment.currency !== "INR"
    ) {
      return Response.json(
        { error: "Invalid captured payment details." },
        { status: 400 }
      );
    }

    const result = await env.DB.prepare(`
      UPDATE orders
      SET payment_status = 'Paid',
          razorpay_payment_id = ?,
          payment_verified_at = COALESCE(
            payment_verified_at,
            CURRENT_TIMESTAMP
          )
      WHERE razorpay_order_id = ?
        AND payment_method = 'Razorpay'
        AND payment_status = 'Pending'
        AND total * 100 = ?
    `).bind(
      payment.id,
      payment.order_id,
      payment.amount
    ).run();

    const changes = Number(result?.meta?.changes ?? 0);

    if (changes > 0) {
      return Response.json({
        received: true,
        updated: true
      });
    }

    const order = await env.DB.prepare(`
      SELECT id, total, payment_status, razorpay_payment_id
      FROM orders
      WHERE razorpay_order_id = ?
        AND payment_method = 'Razorpay'
      LIMIT 1
    `).bind(payment.order_id).first();

    if (!order) {
      return Response.json(
        { error: "Matching store order was not found." },
        { status: 503 }
      );
    }

    if (
      Math.round(Number(order.total) * 100) !== payment.amount
    ) {
      return Response.json(
        { error: "Payment amount does not match the store order." },
        { status: 400 }
      );
    }

    if (
      order.payment_status === 'Paid' &&
      order.razorpay_payment_id === payment.id
    ) {
      return Response.json({
        received: true,
        duplicate: true
      });
    }

    if (order.payment_status === 'Paid') {
      return Response.json(
        { error: "Order is already paid with a different payment ID." },
        { status: 409 }
      );
    }

    return Response.json(
      { error: "Order could not be updated. Retry delivery." },
      { status: 503 }
    );

  } catch (error) {
    return Response.json(
      { error: "Webhook processing failed." },
      { status: 500 }
    );
  }
}
