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

export async function onRequestPost({ request, env }) {
  try {
    const body = await request.json();

    if (
      typeof body.password !== "string" ||
      body.password.length > 200 ||
      !env.ADMIN_PASSWORD
    ) {
      return Response.json({ error: "Invalid login." }, { status: 401 });
    }

    if (body.password !== env.ADMIN_PASSWORD) {
      return Response.json({ error: "Invalid login." }, { status: 401 });
    }

    const payload = btoa(JSON.stringify({
      exp: Date.now() + 8 * 60 * 60 * 1000
    }));

    const signature = await sign(payload, env.ADMIN_PASSWORD);
    const token = payload + "." + signature;

    return Response.json(
      { success: true },
      {
        headers: {
          "Set-Cookie": `admin_session=${token}; HttpOnly; Secure; SameSite=Strict; Path=/api/admin; Max-Age=28800`
        }
      }
    );
  } catch {
    return Response.json({ error: "Login failed." }, { status: 400 });
  }
}
