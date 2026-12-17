import { isAdmin } from "./_auth.js";

export async function onRequestGet({ request, env }) {
  if (!(await isAdmin(request, env))) {
    return Response.json(
      { error: "Unauthorized" },
      { status: 401 }
    );
  }

  try {
    const result = await env.DB.prepare(`
      SELECT
        o.id,
        o.customer_name,
        o.phone,
        o.pincode,
        o.address,
        o.payment_method,
        o.payment_status,
o.razorpay_order_id,
o.razorpay_payment_id,
        o.subtotal,
        o.shipping,
        o.total,
        o.status,
        o.created_at,
        i.product_name,
        i.size,
        i.quantity,
        i.unit_price
      FROM orders o
      LEFT JOIN order_items i ON o.id = i.order_id
      ORDER BY o.created_at DESC
      LIMIT 100
    `).all();

    const orders = {};

    for (const row of result.results || []) {
      if (!orders[row.id]) {
        orders[row.id] = {
          id: row.id,
          customerName: row.customer_name,
          phone: row.phone,
          pincode: row.pincode,
          address: row.address,
          paymentMethod: row.payment_method,
          paymentStatus: row.payment_status,
razorpayOrderId: row.razorpay_order_id,
razorpayPaymentId: row.razorpay_payment_id,
          subtotal: row.subtotal,
          shipping: row.shipping,
          total: row.total,
          status: row.status,
          createdAt: row.created_at,
          items: []
        };
      }

      if (row.product_name) {
        orders[row.id].items.push({
          product: row.product_name,
          size: row.size,
          quantity: row.quantity,
          price: row.unit_price
        });
      }
    }

    return Response.json(
      { success: true, orders: Object.values(orders) },
      {
        headers: {
          "Cache-Control": "no-store"
        }
      }
    );

  } catch {
    return Response.json(
      { error: "Could not load orders." },
      { status: 500 }
    );
  }
}
