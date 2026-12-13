
const { Readable } = require("node:stream");
const { timingSafeEqual } = require("node:crypto");

const UPSTREAM = "https://api.kilo.ai";
const ALLOWED_METHODS = new Set([
  "GET", "HEAD", "POST", "PUT", "PATCH",
  "DELETE", "OPTIONS"
]);

const HOP_HEADERS = new Set([
  "host",
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
  "content-length",
  "accept-encoding",
  "expect"
]);

function json(res, status, message) {
  res.statusCode = status;
  res.setHeader("content-type", "application/json");
  res.setHeader("cache-control", "no-store");
  res.end(JSON.stringify({ error: message }));
}

function authorized(req) {
  const expected = process.env.PROXY_SECRET;
  const supplied = req.headers["x-proxy-key"];

  if (!expected || typeof supplied !== "string") {
    return false;
  }

  const a = Buffer.from(expected);
  const b = Buffer.from(supplied);

  return a.length === b.length && timingSafeEqual(a, b);
}

module.exports = async function handler(req, res) {
  try {
    // Authentication
    if (!authorized(req)) {
      return json(res, 401, "Unauthorized");
    }

    // Method validation
    const method = req.method.toUpperCase();

    if (!ALLOWED_METHODS.has(method)) {
      res.setHeader("Allow", [...ALLOWED_METHODS].join(", "));
      return json(res, 405, "Method Not Allowed");
    }

    // Read original path and query
    const incoming = new URL(
      req.url,
      `https://${req.headers.host || "localhost"}`
    );

    const originalPath =
      incoming.searchParams.get("__proxy_path") || "";

    incoming.searchParams.delete("__proxy_path");

    // Fixed upstream: no user-controlled destination
    const target = new URL(
      originalPath.replace(/^\/+/, ""),
      UPSTREAM + "/"
    );

    target.search = incoming.search;

    // Forward request headers
    const headers = {};

    for (const [name, value] of Object.entries(req.headers)) {
      const key = name.toLowerCase();

      if (
        HOP_HEADERS.has(key) ||
        key === "x-proxy-key" ||
        key.startsWith("x-forwarded-") ||
        key.startsWith("x-vercel-") ||
        value === undefined
      ) {
        continue;
      }

      headers[key] = value;
    }

    headers["accept-encoding"] = "identity";

    // Stream request body without buffering
    const hasBody = !["GET", "HEAD"].includes(method);

    const options = {
      method,
      headers,
      redirect: "manual"
    };

    if (hasBody) {
      options.body = Readable.toWeb(req);
      options.duplex = "half";
    }

    // Outbound request from Vercel infrastructure
    const upstream = await fetch(target, options);

    // Preserve upstream status and response headers
    res.statusCode = upstream.status;

    for (const [name, value] of upstream.headers.entries()) {
      const key = name.toLowerCase();

      if (
        HOP_HEADERS.has(key) ||
        key === "content-encoding" ||
        key === "set-cookie"
      ) {
        continue;
      }

      // Keep redirects on the Vercel domain
      if (key === "location") {
        try {
          const redirect = new URL(value, UPSTREAM);

          if (redirect.hostname === "api.kilo.ai") {
            const host = req.headers.host;

            res.setHeader(
              "location",
              `https://${host}${redirect.pathname}${redirect.search}${redirect.hash}`
            );
            continue;
          }
        } catch (_) {}
      }

      res.setHeader(key, value);
    }

    // Preserve multiple cookies
    if (typeof upstream.headers.getSetCookie === "function") {
      const cookies = upstream.headers.getSetCookie();

      if (cookies.length) {
        res.setHeader("set-cookie", cookies);
      }
    }

    res.setHeader("cache-control", "no-store");

    // Stream response directly to client
    if (!upstream.body || method === "HEAD") {
      return res.end();
    }

    const stream = Readable.fromWeb(upstream.body);

    stream.on("error", (error) => {
      console.error("Upstream stream error:", error.message);
      res.destroy(error);
    });

    res.on("close", () => {
      if (!res.writableEnded) {
        stream.destroy();
      }
    });

    stream.pipe(res);

  } catch (error) {
    console.error("Proxy error:", error);

    if (!res.headersSent) {
      return json(res, 502, "Upstream connection failed");
    }

    res.destroy(error);
  }
};

// Disable automatic request body parsing
module.exports.config = {
  api: {
    bodyParser: false
  },
  maxDuration: 60
};
