export async function onRequestPost({ request, env }) {
  try {
    if (!env.RAZORPAY_KEY_ID || !env.RAZORPAY_KEY_SECRET || !env.DB) {
      return Response.json(
        { error: "Payment verification is not configured." },
        { status: 503 }
      );
    }

    const body = await request.json();

    const storeOrderId = String(body.storeOrderId || "");
    const razorpayOrderId = String(body.razorpay_order_id || "");
    const razorpayPaymentId = String(body.razorpay_payment_id || "");
    const signature = String(body.razorpay_signature || "");

    if (
      !storeOrderId ||
      !razorpayOrderId ||
      !razorpayPaymentId ||
      !/^[a-f0-9]{64}$/i.test(signature)
    ) {
      return Response.json(
        { error: "Invalid payment details." },
        { status: 400 }
      );
    }

    const order = await env.DB.prepare(`
      SELECT id, total, razorpay_order_id, payment_status
      FROM orders
      WHERE id = ?
    `).bind(storeOrderId).first();

    if (!order || order.razorpay_order_id !== razorpayOrderId) {
      return Response.json(
        { error: "Order not found or payment mismatch." },
        { status: 400 }
      );
    }

    if (order.payment_status === "Paid") {
      return Response.json({
        success: true,
        message: "Payment already verified."
      });
    }

    const encoder = new TextEncoder();

    const key = await crypto.subtle.importKey(
      "raw",
      encoder.encode(env.RAZORPAY_KEY_SECRET),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"]
    );

    const signedData = encoder.encode(
      razorpayOrderId + "|" + razorpayPaymentId
    );

    const signatureBuffer = await crypto.subtle.sign(
      "HMAC",
      key,
      signedData
    );

    const expectedSignature = Array.from(
      new Uint8Array(signatureBuffer)
    ).map(byte => byte.toString(16).padStart(2, "0")).join("");

    const actualBytes = Uint8Array.from(
      signature.match(/.{2}/g),
      byte => parseInt(byte, 16)
    );

    const expectedBytes = Uint8Array.from(
      expectedSignature.match(/.{2}/g),
      byte => parseInt(byte, 16)
    );

    if (actualBytes.length !== expectedBytes.length) {
      return Response.json(
        { error: "Payment signature verification failed." },
        { status: 400 }
      );
    }

    let difference = 0;

    for (let i = 0; i < expectedBytes.length; i++) {
      difference |= expectedBytes[i] ^ actualBytes[i];
    }

    if (difference !== 0) {
      return Response.json(
        { error: "Payment signature verification failed." },
        { status: 400 }
      );
    }

    const paymentResponse = await fetch(
      "https://api.razorpay.com/v1/payments/" +
      encodeURIComponent(razorpayPaymentId),
      {
        headers: {
          "Authorization": "Basic " + btoa(
            env.RAZORPAY_KEY_ID + ":" + env.RAZORPAY_KEY_SECRET
          )
        }
      }
    );

    const payment = await paymentResponse.json();

    if (
      !paymentResponse.ok ||
      payment.order_id !== razorpayOrderId ||
      payment.status !== "captured" ||
      payment.amount !== order.total * 100 ||
      payment.currency !== "INR"
    ) {
      return Response.json(
        { error: "Payment amount or status could not be verified." },
        { status: 409 }
      );
    }

    await env.DB.prepare(`
      UPDATE orders
      SET payment_status = 'Paid',
          razorpay_payment_id = ?,
          payment_verified_at = CURRENT_TIMESTAMP
      WHERE id = ?
        AND razorpay_order_id = ?
        AND payment_status = 'Pending'
    `).bind(
      razorpayPaymentId,
      storeOrderId,
      razorpayOrderId
    ).run();

    return Response.json({
      success: true,
      message: "Payment verified.",
      storeOrderId
    });

  } catch (error) {
    return Response.json(
      { error: "Unable to verify payment. Please contact the store." },
      { status: 500 }
    );
  }
}
