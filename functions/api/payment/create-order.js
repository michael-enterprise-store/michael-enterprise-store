
export async function onRequestPost({ request, env }) {
  try {
    // Check required configuration
    const missingConfig = [];

    if (!env.RAZORPAY_KEY_ID) missingConfig.push("RAZORPAY_KEY_ID");
    if (!env.RAZORPAY_KEY_SECRET) missingConfig.push("RAZORPAY_KEY_SECRET");
    if (!env.DB) missingConfig.push("DB");

    if (missingConfig.length) {
      return Response.json(
        {
          error: "Payment service is not configured.",
          missing: missingConfig
        },
        { status: 503 }
      );
    }

    // Read checkout details
    let body;

    try {
      body = await request.json();
    } catch {
      return Response.json(
        { error: "Invalid checkout request." },
        { status: 400 }
      );
    }

    const name = String(body.name || "").trim();
    const phone = String(body.phone || "").trim();
    const pincode = String(body.pincode || "").trim();
    const address = String(body.address || "").trim();
    const items = body.items;

    if (
      !name || name.length > 100 ||
      !/^[0-9]{10}$/.test(phone) ||
      !/^[0-9]{6}$/.test(pincode) ||
      !address || address.length > 500
    ) {
      return Response.json(
        { error: "Please check your customer details." },
        { status: 400 }
      );
    }

    if (
      !Array.isArray(items) ||
      items.length === 0 ||
      items.length > 20
    ) {
      return Response.json(
        { error: "Your bag is empty or invalid." },
        { status: 400 }
      );
    }

    // Product pricing
    const prices = {
      S: 568,
      M: 568,
      L: 568,
      XL: 568,
      XXL: 568,
      "3XL": 599
    };

    const cleanItems = [];

    for (const item of items) {
      const size = String(item?.size || "");

      if (!Object.hasOwn(prices, size)) {
        return Response.json(
          { error: "Invalid product size." },
          { status: 400 }
        );
      }

      cleanItems.push({
        size,
        price: prices[size]
      });
    }

    // Calculate order total
    const subtotal = cleanItems.reduce(
      (sum, item) => sum + item.price,
      0
    );

    const shipping = subtotal >= 999 ? 0 : 79;
    const total = subtotal + shipping;

    const storeOrderId = crypto.randomUUID();

    // Create Razorpay order
    const auth = btoa(
      env.RAZORPAY_KEY_ID + ":" + env.RAZORPAY_KEY_SECRET
    );

    const gatewayResponse = await fetch(
      "https://api.razorpay.com/v1/orders",
      {
        method: "POST",
        headers: {
          Authorization: "Basic " + auth,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          amount: total * 100,
          currency: "INR",
          receipt: storeOrderId,
          notes: {
            store_order_id: storeOrderId
          }
        })
      }
    );

    const gatewayOrder = await gatewayResponse.json();

    if (!gatewayResponse.ok || !gatewayOrder.id) {
      return Response.json(
        { error: "Unable to start online payment. Please try again." },
        { status: 502 }
      );
    }

    // Save order and items in D1
    const statements = [
      env.DB.prepare(`
        INSERT INTO orders
        (
          id, customer_name, phone, pincode, address,
          payment_method, subtotal, shipping, total,
          status, payment_status, razorpay_order_id
        )
        VALUES (?, ?, ?, ?, ?, 'Razorpay', ?, ?, ?, 'Pending', 'Pending', ?)
      `).bind(
        storeOrderId,
        name,
        phone,
        pincode,
        address,
        subtotal,
        shipping,
        total,
        gatewayOrder.id
      )
    ];

    for (const item of cleanItems) {
      statements.push(
        env.DB.prepare(`
          INSERT INTO order_items
          (order_id, product_name, size, quantity, unit_price)
          VALUES (?, 'SHIVOHAM', ?, 1, ?)
        `).bind(
          storeOrderId,
          item.size,
          item.price
        )
      );
    }

    await env.DB.batch(statements);

    return Response.json({
      success: true,
      storeOrderId,
      razorpayOrderId: gatewayOrder.id,
      amount: gatewayOrder.amount,
      currency: gatewayOrder.currency,
      keyId: env.RAZORPAY_KEY_ID,
      subtotal,
      shipping,
      total
    }, { status: 201 });

  } catch (error) {
    return Response.json(
      { error: "Unable to start online payment. Please try again." },
      { status: 500 }
    );
  }
}

// Temporary configuration diagnostic
export async function onRequestGet({ env }) {
  const missing = [];

  if (!env.RAZORPAY_KEY_ID) missing.push("RAZORPAY_KEY_ID");
  if (!env.RAZORPAY_KEY_SECRET) missing.push("RAZORPAY_KEY_SECRET");
  if (!env.RAZORPAY_WEBHOOK_SECRET) missing.push("RAZORPAY_WEBHOOK_SECRET");
  if (!env.DB) missing.push("DB");

  return Response.json({
    configured: missing.length === 0,
    missing
  });
}
