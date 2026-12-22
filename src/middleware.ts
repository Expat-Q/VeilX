import { NextResponse, type NextRequest } from "next/server";

export function middleware(request: NextRequest) {
  const response = NextResponse.next();

  // 1. Core Production Security Headers
  response.headers.set("X-Frame-Options", "DENY");
  response.headers.set("X-Content-Type-Options", "nosniff");
  response.headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
  response.headers.set("Permissions-Policy", "camera=(), microphone=(), geolocation=()");

  // 2. Strict Transport Security (HSTS) in Production
  if (process.env.NODE_ENV === "production") {
    response.headers.set("Strict-Transport-Security", "max-age=63072000; includeSubDomains; preload");
  }

  // 3. Content Security Policy (SEC-11: 'wasm-unsafe-eval' only in production; allow webpack eval in local dev)
  const isDev = process.env.NODE_ENV !== "production";
  const cspHeader = [
    "default-src 'self'",
    isDev
      ? "script-src 'self' 'wasm-unsafe-eval' 'unsafe-eval' 'unsafe-inline'"
      : "script-src 'self' 'wasm-unsafe-eval' 'unsafe-inline'",
    "worker-src 'self' blob:",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: https: pbs.twimg.com abs.twimg.com unavatar.io",
    "font-src 'self' data:",
    "connect-src 'self' https: wss:",
    "frame-ancestors 'none'",
    "object-src 'none'",
    "base-uri 'self'",
  ].join("; ");

  response.headers.set("Content-Security-Policy", cspHeader);

  // 4. CSRF / Origin Verification for State-Changing API Endpoints
  const method = request.method.toUpperCase();
  const pathname = request.nextUrl.pathname;
  if (pathname.startsWith("/api/") && ["POST", "PUT", "DELETE", "PATCH"].includes(method)) {
    const isWebhookOrCron =
      pathname.startsWith("/api/cron/") ||
      pathname.startsWith("/api/sync") ||
      pathname.startsWith("/api/webhooks/paj");

    if (!isWebhookOrCron) {
      const origin = request.headers.get("origin");
      const referer = request.headers.get("referer");
      const host = request.headers.get("x-forwarded-host") || request.headers.get("host") || "";

      const allowedHosts = new Set<string>();
      if (host) allowedHosts.add(host.toLowerCase());
      for (const envUrl of [
        process.env.NEXT_PUBLIC_APP_URL,
        process.env.RENDER_EXTERNAL_URL,
        process.env.VERCEL_URL ? `https://${process.env.VERCEL_URL}` : undefined,
      ]) {
        if (!envUrl) continue;
        try {
          allowedHosts.add(new URL(envUrl).host.toLowerCase());
        } catch {
          // ignore malformed env URL
        }
      }

      const sourceHeader = origin || referer;
      if (!sourceHeader) {
        if (process.env.NODE_ENV === "production") {
          return new NextResponse(
            JSON.stringify({ error: "CSRF_FORBIDDEN: Missing Origin/Referer header." }),
            { status: 403, headers: { "Content-Type": "application/json" } }
          );
        }
      } else {
        try {
          const sourceUrl = new URL(sourceHeader);
          const sourceHost = sourceUrl.host.toLowerCase();
          const isAllowedOrigin = allowedHosts.has(sourceHost);

          if (!isAllowedOrigin) {
            return new NextResponse(
              JSON.stringify({ error: "CSRF_FORBIDDEN: Cross-origin state mutating request blocked." }),
              { status: 403, headers: { "Content-Type": "application/json" } }
            );
          }
        } catch {
          return new NextResponse(
            JSON.stringify({ error: "INVALID_ORIGIN: Malformed origin/referer header." }),
            { status: 400, headers: { "Content-Type": "application/json" } }
          );
        }
      }
    }
  }

  return response;
}

export const config = {
  matcher: [
    /*
     * Match all request paths except for:
     * - _next/static (static files)
     * - _next/image (image optimization files)
     * - favicon.ico (favicon file)
     * - public assets
     */
    "/((?!_next/static|_next/image|favicon.ico).*)",
  ],
};
