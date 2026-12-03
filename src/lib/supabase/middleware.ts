import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";

export const PROTECTED_PREFIXES = ["/dashboard", "/library", "/topics", "/quiz", "/report", "/plan", "/progress", "/assistant", "/settings"];

const SUPABASE_AUTH_TIMEOUT_MS = 4000;

export function isProtectedPath(pathname: string): boolean {
  return PROTECTED_PREFIXES.some((p) => pathname === p || pathname.startsWith(p + "/"));
}

function hasSupabaseAuthCookie(request: NextRequest): boolean {
  return request.cookies.getAll().some((c) => c.name.startsWith("sb-") && c.name.includes("-auth-token"));
}

function fetchWithTimeout(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const controller = new AbortController();
  const upstream = init?.signal;
  if (upstream?.aborted) {
    controller.abort(upstream.reason);
  } else if (upstream) {
    upstream.addEventListener("abort", () => controller.abort(upstream.reason), { once: true });
  }
  const timeoutId = setTimeout(() => controller.abort(new Error("Supabase auth timeout")), SUPABASE_AUTH_TIMEOUT_MS);
  return fetch(input, { ...init, signal: controller.signal }).finally(() => clearTimeout(timeoutId));
}

function redirectToLogin(request: NextRequest): NextResponse {
  const to = request.nextUrl.clone();
  to.pathname = "/login";
  to.searchParams.set("next", request.nextUrl.pathname);
  return NextResponse.redirect(to);
}

export async function updateSession(request: NextRequest) {
  let response = NextResponse.next({ request });
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL, key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !key) return response; // setup screen explains missing configuration

  const protectedRoute = isProtectedPath(request.nextUrl.pathname);
  if (!hasSupabaseAuthCookie(request)) {
    return protectedRoute ? redirectToLogin(request) : response;
  }

  const supabase = createServerClient(url, key, {
    cookies: {
      getAll: () => request.cookies.getAll(),
      setAll: (list) => {
        list.forEach(({ name, value }) => request.cookies.set(name, value));
        response = NextResponse.next({ request });
        list.forEach(({ name, value, options }) => response.cookies.set(name, value, options));
      },
    },
    global: { fetch: fetchWithTimeout },
  });

  try {
    const { data: { user } } = await supabase.auth.getUser();
    if (!user && protectedRoute) {
      return redirectToLogin(request);
    }
  } catch {
    // Bounded timeout or transient network failure in Edge Middleware:
    // fail open to the Node.js AppLayout/API auth guards instead of 504ing.
    return response;
  }
  return response;
}
