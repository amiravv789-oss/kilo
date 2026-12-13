import { Readable } from "node:stream";

const TARGET = "https://api.kilo.ai";

export default async function handler(req, res) {
  try {
    const incoming = new URL(req.url, "https://vercel.local");
    const path = incoming.pathname.replace(/^\/api/, "") || "/";
    const target = new URL(path + incoming.search, TARGET);

    const headers = new Headers();
    const allowedHeaders = [
      "authorization",
      "content-type",
      "accept",
      "user-agent",
      "x-api-key",
      "anthropic-version"
    ];

    for (const name of allowedHeaders) {
      if (req.headers[name]) headers.set(name, req.headers[name]);
    }

    const options = {
      method: req.method,
      headers,
      redirect: "manual",
      signal: AbortSignal.timeout(55000)
    };

    if (!["GET", "HEAD"].includes(req.method)) {
      options.body = req;
      options.duplex = "half";
    }

    const response = await fetch(target, options);
    res.statusCode = response.status;

    response.headers.forEach((value, key) => {
      if (![
        "connection",
        "transfer-encoding",
        "content-length",
        "content-encoding"
      ].includes(key.toLowerCase())) {
        res.setHeader(key, value);
      }
    });

    if (!response.body) return res.end();
    Readable.fromWeb(response.body).pipe(res);
  } catch (error) {
    console.error("Proxy error:", error);
    if (!res.headersSent) {
      res.statusCode = 502;
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({
        error: "Upstream request failed",
        message: error.message
      }));
    } else {
      res.destroy(error);
    }
  }
}
