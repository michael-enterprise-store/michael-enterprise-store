
export async function onRequestPost({ request, env }) {
  try {
    if (
      !env.RAZORPAY_KEY_ID ||
      !env.RAZORPAY_KEY_SECRET ||
      !env.DB
    ) {
      return Response.json(
        { error: "Payment verification is not configured." },
        { status: 503 }
      );
    }

    let body;

    try {
      body = await request.json();
    } catch {
      return Response.json(
        { error: "Invalid request body." },
        { status: 400 }
      );
    }

    const storeOrderId = String(body.storeOrderId || "");
    const razorpayOrderId = String(body.razorpay_order_id || "");
    const razorpayPaymentId = String(body.razorpay_payment_id || "");
    const signature = String(body.razorpay_signature || "");

    if (
      !storeOrderId ||
      !razorpayOrderId ||
      !razorpayPaymentId ||
      storeOrderId.length > 100 ||
      razorpayOrderId.length > 100 ||
      razorpayPaymentId.length > 100 ||
      !/^[a-f0-9]{64}$/i.test(signature)
    ) {
      return Response.json(
        { error: "Invalid payment details." },
        { status: 400 }
      );
    }

    const order = await env.DB.prepare(`
      SELECT
        id,
        total,
        razorpay_order_id,
        payment_status,
        razorpay_payment_id
      FROM orders
      WHERE id = ?
        AND payment_method = 'Razorpay'
      LIMIT 1
    `).bind(storeOrderId).first();

    if (
      !order ||
      order.razorpay_order_id !== razorpayOrderId
    ) {
      return Response.json(
        { error: "Order not found or payment mismatch." },
        { status: 400 }
      );
    }

    const encoder = new TextEncoder();

    // Verify Razorpay checkout signature.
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
    )
      .map(byte => byte.toString(16).padStart(2, "0"))
      .join("");

    let difference = 0;

    for (let i = 0; i < expectedSignature.length; i++) {
      difference |=
        expectedSignature.charCodeAt(i) ^
        signature.toLowerCase().charCodeAt(i);
    }

    if (difference !== 0) {
      return Response.json(
        { error: "Payment signature verification failed." },
        { status: 400 }
      );
    }

    // Verify the payment directly with Razorpay.
    const paymentResponse = await fetch(
      "https://api.razorpay.com/v1/payments/" +
      encodeURIComponent(razorpayPaymentId),
      {
        headers: {
          "Authorization": "Basic " + btoa(
            env.RAZORPAY_KEY_ID + ":" +
            env.RAZORPAY_KEY_SECRET
          )
        }
      }
    );

    let payment;

    try {
      payment = await paymentResponse.json();
    } catch {
      return Response.json(
        { error: "Unable to verify payment with Razorpay." },
        { status: 502 }
      );
    }

    const expectedAmount = Math.round(
      Number(order.total) * 100
    );

    if (
      !paymentResponse.ok ||
      payment.id !== razorpayPaymentId ||
      payment.order_id !== razorpayOrderId ||
      payment.status !== "captured" ||
      !Number.isSafeInteger(expectedAmount) ||
      expectedAmount <= 0 ||
      payment.amount !== expectedAmount ||
      payment.currency !== "INR"
    ) {
      return Response.json(
        { error: "Payment amount or status could not be verified." },
        { status: 409 }
      );
    }

    // Handle an already-paid order only after full verification.
    if (order.payment_status === "Paid") {
      if (order.razorpay_payment_id === razorpayPaymentId) {
        return Response.json({
          success: true,
          message: "Payment already verified."
        });
      }

      return Response.json(
        { error: "Order is already paid with a different payment ID." },
        { status: 409 }
      );
    }

    if (order.payment_status !== "Pending") {
      return Response.json(
        { error: "Order is not awaiting payment." },
        { status: 409 }
      );
    }

    // Conditional update protects against duplicate and concurrent requests.
    const result = await env.DB.prepare(`
      UPDATE orders
      SET payment_status = 'Paid',
          razorpay_payment_id = ?,
          payment_verified_at = COALESCE(
            payment_verified_at,
            CURRENT_TIMESTAMP
          )
      WHERE id = ?
        AND razorpay_order_id = ?
        AND payment_method = 'Razorpay'
        AND payment_status = 'Pending'
    `).bind(
      razorpayPaymentId,
      storeOrderId,
      razorpayOrderId
    ).run();

    const changes = Number(result?.meta?.changes ?? 0);

    if (changes > 0) {
      return Response.json({
        success: true,
        message: "Payment verified.",
        storeOrderId
      });
    }

    // Check whether a concurrent webhook or verification updated the order.
    const updatedOrder = await env.DB.prepare(`
      SELECT payment_status, razorpay_payment_id
      FROM orders
      WHERE id = ?
      LIMIT 1
    `).bind(storeOrderId).first();

    if (
      updatedOrder?.payment_status === "Paid" &&
      updatedOrder?.razorpay_payment_id === razorpayPaymentId
    ) {
      return Response.json({
        success: true,
        message: "Payment already verified."
      });
    }

    return Response.json(
      { error: "Payment could not be recorded. Please contact support." },
      { status: 409 }
    );

  } catch (error) {
    return Response.json(
      { error: "Unable to verify payment. Please contact the store." },
      { status: 500 }
    );
  }
}
