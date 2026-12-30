/**
 * Which browser pages may call the servers. Neither has any authentication, and
 * both can run commands, while a browser lets every page on the web send a plain
 * POST or open a WebSocket to localhost. It always names the page in `Origin`;
 * local tools send none.
 */

const LOCAL_HOSTNAMES = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** No page at all, or one served from this machine. */
export function isLocalOrigin(origin: string | null): boolean {
  if (origin === null) return true;
  try {
    return LOCAL_HOSTNAMES.has(new URL(origin).hostname);
  } catch {
    return false;
  }
}

function hostnameOf(host: string | null): string | null {
  if (!host) return null;
  try {
    return new URL(`http://${host}`).hostname;
  } catch {
    return null;
  }
}

/**
 * A local page, or the UI opened under another name of this machine (over the
 * LAN, or through a proxy that passes the name on). The port is left out,
 * since the page and the chat server are on different ones.
 */
export function isTrustedOrigin(request: Request): boolean {
  const origin = request.headers.get("origin");
  if (isLocalOrigin(origin)) return true;
  // The browser sets this one itself; a page cannot.
  if (request.headers.get("sec-fetch-site") === "same-origin") return true;
  let page: string;
  try {
    page = new URL(origin!).hostname;
  } catch {
    return false;
  }
  return [request.headers.get("host"), request.headers.get("x-forwarded-host")].some((h) => hostnameOf(h) === page);
}
