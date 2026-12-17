
export async function onRequestPost({ request, env }) {
  try {
    if (!env.RAZORPAY_WEBHOOK_SECRET || !env.DB) {
      return Response.json(
        { error: "Webhook is not configured." },
        { status: 503 }
      );
    }

    const signature = request.headers.get("x-razorpay-signature");

    if (!signature || !/^[a-f0-9]{64}$/i.test(signature)) {
      return Response.json(
        { error: "Invalid signature." },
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
      difference |= expected.charCodeAt(i) ^ signature.toLowerCase().charCodeAt(i);
    }

    if (difference !== 0) {
      return Response.json(
        { error: "Signature verification failed." },
        { status: 400 }
      );
    }

    const event = JSON.parse(rawBody);

    if (event.event === "payment.captured") {
      const payment = event.payload?.payment?.entity;

      if (!payment?.order_id || !payment?.id) {
        return Response.json({ received: true });
      }

      await env.DB.prepare(`
        UPDATE orders
        SET payment_status = 'Paid',
            razorpay_payment_id = ?,
            payment_verified_at = COALESCE(
              payment_verified_at,
              CURRENT_TIMESTAMP
            )
        WHERE razorpay_order_id = ?
          AND payment_method = 'Razorpay'
          AND payment_status != 'Paid'
          AND total * 100 = ?
      `).bind(
        payment.id,
        payment.order_id,
        payment.amount
      ).run();
    }

    return Response.json({ received: true });

  } catch (error) {
    return Response.json(
      { error: "Webhook processing failed." },
      { status: 500 }
    );
  }
}

