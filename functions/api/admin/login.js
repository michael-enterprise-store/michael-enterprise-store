
async function sign(payload, password) {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(password),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );

  const signature = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(payload)
  );

  return btoa(String.fromCharCode(...new Uint8Array(signature)));
}

async function hashIP(ip, password) {
  const data = new TextEncoder().encode(password + ":" + ip);
  const hash = await crypto.subtle.digest("SHA-256", data);

  return Array.from(new Uint8Array(hash))
    .map(byte => byte.toString(16).padStart(2, "0"))
    .join("");
}

export async function onRequestPost({ request, env }) {
  try {
    if (!env.ADMIN_PASSWORD || !env.DB) {
      return Response.json(
        { error: "Admin login unavailable." },
        { status: 500 }
      );
    }

    const body = await request.json();

    if (
      typeof body.password !== "string" ||
      body.password.length > 200
    ) {
      return Response.json(
        { error: "Invalid login." },
        { status: 401 }
      );
    }

    const ip = request.headers.get("CF-Connecting-IP") || "unknown";
    const ipHash = await hashIP(ip, env.ADMIN_PASSWORD);
    const now = Date.now();

    const record = await env.DB.prepare(
      "SELECT attempts, window_start FROM admin_login_attempts WHERE ip_hash = ?"
    ).bind(ipHash).first();

    if (
      record &&
      now - record.window_start < 15 * 60 * 1000 &&
      record.attempts >= 5
    ) {
      return Response.json(
        { error: "Too many attempts. Try again in 15 minutes." },
        { status: 429 }
      );
    }

    if (body.password !== env.ADMIN_PASSWORD) {
      await env.DB.prepare(`
        INSERT INTO admin_login_attempts
          (ip_hash, attempts, window_start)
        VALUES (?, 1, ?)
        ON CONFLICT(ip_hash) DO UPDATE SET
          attempts = CASE
            WHEN window_start <= ? THEN 1
            ELSE attempts + 1
          END,
          window_start = CASE
            WHEN window_start <= ? THEN excluded.window_start
            ELSE window_start
          END
      `).bind(
        ipHash,
        now,
        now - 15 * 60 * 1000,
        now - 15 * 60 * 1000
      ).run();

      return Response.json(
        { error: "Invalid login." },
        { status: 401 }
      );
    }

    await env.DB.prepare(
      "DELETE FROM admin_login_attempts WHERE ip_hash = ?"
    ).bind(ipHash).run();

    const payload = btoa(JSON.stringify({
      exp: now + 8 * 60 * 60 * 1000
    }));

    const signature = await sign(payload, env.ADMIN_PASSWORD);
    const token = payload + "." + signature;

    return Response.json(
      { success: true },
      {
        headers: {
          "Set-Cookie": `admin_session=${token}; HttpOnly; Secure; SameSite=Strict; Path=/api/admin; Max-Age=28800`,
          "Cache-Control": "no-store"
        }
      }
    );

  } catch {
    return Response.json(
      { error: "Login failed." },
      { status: 400 }
    );
  }
}
