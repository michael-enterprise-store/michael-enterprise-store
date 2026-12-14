import { isAdmin } from "./_auth.js";

const ALLOWED_STATUSES = [
  "Pending",
  "Confirmed",
  "Dispatched",
  "Delivered",
  "Cancelled"
];

export async function onRequestPost({ request, env }) {
  if (!(await isAdmin(request, env))) {
    return Response.json(
      { error: "Unauthorized" },
      { status: 401 }
    );
  }

  if (request.headers.get("Origin") !== new URL(request.url).origin) {
    return Response.json(
      { error: "Invalid request origin." },
      { status: 403 }
    );
  }

  try {
    const body = await request.json();

    const orderId = String(body.orderId || "");
    const status = String(body.status || "");

    if (
      !orderId ||
      orderId.length > 100 ||
      !ALLOWED_STATUSES.includes(status)
    ) {
      return Response.json(
        { error: "Invalid order or status." },
        { status: 400 }
      );
    }

    const result = await env.DB.prepare(`
      UPDATE orders
      SET status = ?
      WHERE id = ?
    `).bind(status, orderId).run();

    if (!result.meta.changes) {
      return Response.json(
        { error: "Order not found." },
        { status: 404 }
      );
    }

    return Response.json(
      { success: true, orderId, status },
      { headers: { "Cache-Control": "no-store" } }
    );

  } catch {
    return Response.json(
      { error: "Unable to update order status." },
      { status: 500 }
    );
  }
}
