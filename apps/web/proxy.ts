import { webSettings } from "@hirz/config/web";
import { type NextRequest, NextResponse } from "next/server";

const toApi = /^\/(v1|api\/auth|mcp|oauth|openapi\.json|\.well-known|scim|sso|acme|scep|windows|pki)(\/|$)/;

/**
 * Two jobs. Calls to the API pass through, so the browser talks to one origin
 * and cookies never leave it. Pages get a content security policy with a fresh
 * nonce, which is why no page is rendered ahead of time.
 */
export function proxy(request: NextRequest) {
  const { apiUrl, development } = webSettings();
  const { pathname, search } = request.nextUrl;
  if (toApi.test(pathname)) return NextResponse.rewrite(new URL(pathname + search, apiUrl));

  const nonce = Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString("base64");
  const policy = [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${development ? " 'unsafe-eval'" : ""}`,
    `style-src 'self' ${development ? "'unsafe-inline'" : `'nonce-${nonce}'`}`,
    "img-src 'self' blob: data:",
    "font-src 'self'",
    "connect-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join("; ");
  const headers = new Headers(request.headers);
  headers.set("x-nonce", nonce);
  headers.set("content-security-policy", policy);
  const response = NextResponse.next({ request: { headers } });
  response.headers.set("content-security-policy", policy);
  response.headers.set("x-content-type-options", "nosniff");
  response.headers.set("referrer-policy", "no-referrer");
  response.headers.set("permissions-policy", "camera=(), microphone=(), geolocation=()");
  return response;
}

export const config = { matcher: ["/((?!_next/static|_next/image|favicon|icon).*)"] };
