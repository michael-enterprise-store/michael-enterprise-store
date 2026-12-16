
export async function onRequestPost({ request, env }) {
  try {
    const body = await request.json();

    const name = String(body.name || "").trim();
    const phone = String(body.phone || "").trim();
    const pincode = String(body.pincode || "").trim();
    const address = String(body.address || "").trim();
    const items = body.items;

    if (!name || name.length > 100 ||
        !/^[0-9]{10}$/.test(phone) ||
        !/^[0-9]{6}$/.test(pincode) ||
        !address || address.length > 500) {
      return Response.json(
        { error: "Please check your customer details." },
        { status: 400 }
      );
    }

    if (!Array.isArray(items) ||
        items.length === 0 || items.length > 20) {
      return Response.json(
        { error: "Your cart is empty or invalid." },
        { status: 400 }
      );
    }

    const prices = {
      S: 568, M: 568, L: 568,
      XL: 568, XXL: 568, "3XL": 599
    };

    const cleanItems = [];

    for (const item of items) {
      const size = String(item.size || "");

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

    const subtotal = cleanItems.reduce(
      (sum, item) => sum + item.price, 0
    );

    const shipping = subtotal >= 999 ? 0 : 79;
    const total = subtotal + shipping;
    const orderId = crypto.randomUUID();

    const statements = [
      env.DB.prepare(`
        INSERT INTO orders
        (id, customer_name, phone, pincode, address,
         payment_method, subtotal, shipping, total,
         status, payment_status)
        VALUES (?, ?, ?, ?, ?, 'COD', ?, ?, ?, 'Pending', 'Not Required')
      `).bind(
        orderId, name, phone, pincode, address,
        subtotal, shipping, total
      )
    ];

    for (const item of cleanItems) {
      statements.push(
        env.DB.prepare(`
          INSERT INTO order_items
          (order_id, product_name, size, quantity, unit_price)
          VALUES (?, 'SHIVOHAM', ?, 1, ?)
        `).bind(
          orderId, item.size, item.price
        )
      );
    }

    await env.DB.batch(statements);

    return Response.json({
      success: true,
      orderId,
      subtotal,
      shipping,
      total,
      paymentMethod: "COD"
    }, { status: 201 });

  } catch (error) {
    return Response.json(
      { error: "Unable to place order. Please try again." },
      { status: 500 }
    );
  }
}
