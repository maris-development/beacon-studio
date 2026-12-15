export const PROXY_PORT = 8010;

export interface ProxyTarget {
    // Origin of the model server, for reverse_proxy.
    upstream: string;
    // The base URL that Studio uses: the proxy, with the path of the model server.
    baseUrl: string;
}

const LOCAL_HOSTS = ["localhost", "127.0.0.1", "[::1]"];

/** The proxy target for a model server URL, or null when the text is no http(s) URL. */
export function proxyTarget(input: string): ProxyTarget | null {
    let url: URL;
    try {
        url = new URL(input.trim());
    } catch {
        return null;
    }
    if (url.protocol !== "https:" && url.protocol !== "http:") {
        return null;
    }
    const path = url.pathname.replace(/\/+$/, "");
    return { upstream: url.origin, baseUrl: `http://localhost:${PROXY_PORT}${path}` };
}

/** True when the URL points to this computer, so a proxy makes no sense. */
export function isLocalUrl(input: string): boolean {
    try {
        return LOCAL_HOSTS.includes(new URL(input.trim()).hostname);
    } catch {
        return false;
    }
}

/** A Caddyfile that serves the model server on localhost with CORS headers for Studio. */
export function caddyfile(studioOrigin: string, upstream: string): string {
    return [
        "{",
        "    admin off",
        "}",
        "",
        `http://localhost:${PROXY_PORT} {`,
        "    @preflight method OPTIONS",
        // defer: these values replace any CORS headers of the model server.
        "    header {",
        `        Access-Control-Allow-Origin "${studioOrigin}"`,
        '        Access-Control-Allow-Methods "GET, POST, OPTIONS"',
        '        Access-Control-Allow-Headers "Authorization, Content-Type"',
        "        defer",
        "    }",
        "    respond @preflight 204",
        `    reverse_proxy ${upstream} {`,
        "        header_up Host {upstream_hostport}",
        // A server with its own origin check, such as Ollama, refuses the Studio origin.
        "        header_up -Origin",
        "    }",
        "}",
        ""
    ].join("\n");
}
