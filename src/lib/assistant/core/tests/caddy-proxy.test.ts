import { describe, expect, it } from "vitest";
import { caddyfile, isLocalUrl, proxyTarget } from "../caddy-proxy";

describe("proxyTarget", () => {
    it("splits the origin and keeps the path on the proxy", () => {
        expect(proxyTarget(" https://api.example.org/v1/ ")).toEqual({
            upstream: "https://api.example.org",
            baseUrl: "http://localhost:8010/v1"
        });
    });

    it("keeps a port in the upstream", () => {
        expect(proxyTarget("http://10.1.2.3:11434/v1")?.upstream).toBe("http://10.1.2.3:11434");
    });

    it("refuses text that is no http(s) URL", () => {
        expect(proxyTarget("")).toBeNull();
        expect(proxyTarget("api.example.org")).toBeNull();
        expect(proxyTarget("ftp://api.example.org")).toBeNull();
    });
});

describe("isLocalUrl", () => {
    it("knows the local hosts", () => {
        expect(isLocalUrl("http://localhost:11434/v1")).toBe(true);
        expect(isLocalUrl("http://127.0.0.1:1234/v1")).toBe(true);
        expect(isLocalUrl("https://api.example.org/v1")).toBe(false);
        expect(isLocalUrl("nonsense")).toBe(false);
    });
});

describe("caddyfile", () => {
    it("allows the Studio origin and proxies to the upstream", () => {
        const text = caddyfile("https://studio.example.org", "https://api.example.org");
        expect(text).toContain('Access-Control-Allow-Origin "https://studio.example.org"');
        expect(text).toContain("reverse_proxy https://api.example.org {");
        expect(text).toContain("header_up Host {upstream_hostport}");
        expect(text).toContain("header_up -Origin");
        expect(text).toContain("respond @preflight 204");
    });
});
