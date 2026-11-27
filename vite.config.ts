import tailwindcss from "@tailwindcss/vite";
import devtoolsJson from "vite-plugin-devtools-json";
import { sveltekit } from "@sveltejs/kit/vite";
import { defineConfig } from "vitest/config";
import { execSync } from "node:child_process";
import { brandPlugin, resolveBrand } from "./scripts/brand.js";

const DEFAULT_REPO_URL = "https://github.com/maris-development/beacon-studio";

function git(command: string): string {
    return execSync(`git ${command}`, { stdio: ["ignore", "pipe", "ignore"] })
        .toString()
        .trim();
}

// Remote URLs come in ssh and `.git` forms. The commit link needs the https form.
function toHttpsUrl(remote: string): string {
    const cleaned = remote.trim().replace(/\.git$/, "");
    const scp = /^git@([^:]+):(.+)$/.exec(cleaned);
    if (scp) return `https://${scp[1]}/${scp[2]}`;
    const sshUrl = /^ssh:\/\/git@([^/]+)\/(.+)$/.exec(cleaned);
    if (sshUrl) return `https://${sshUrl[1]}/${sshUrl[2]}`;
    return cleaned;
}

// CI runners often check out without git metadata, so the env vars come first.
function buildInfo() {
    const env = process.env;
    let commit = env.GIT_COMMIT ?? env.GITHUB_SHA ?? env.CI_COMMIT_SHA ?? "";
    let branch = env.GIT_BRANCH ?? env.GITHUB_REF_NAME ?? env.CI_COMMIT_REF_NAME ?? "";
    let repoUrl = env.GIT_REPO_URL ?? "";
    let dirty = false;

    try {
        if (!commit) commit = git("rev-parse HEAD");
        if (!branch) branch = git("rev-parse --abbrev-ref HEAD");
        if (!repoUrl) repoUrl = toHttpsUrl(git("remote get-url origin"));
        dirty = git("status --porcelain") !== "";
    } catch {
        // No git repository and no env vars: the app shows an unknown commit.
    }

    const url = repoUrl && commit ? `${repoUrl.replace(/\.git$/, "")}/commit/${commit}` : "";
    console.log(`[beacon-studio] commit: ${url}`);

    return {
        __GIT_COMMIT__: JSON.stringify(commit),
        __GIT_BRANCH__: JSON.stringify(branch),
        __GIT_DIRTY__: JSON.stringify(dirty),
        __GIT_REPO_URL__: JSON.stringify(repoUrl || DEFAULT_REPO_URL),
        __BUILD_TIME__: JSON.stringify(new Date().toISOString())
    };
}

// A self-hosted build sends nothing. Set STUDIO_TELEMETRY=on to send usage events.
function telemetryFlag() {
    const enabled = (process.env.STUDIO_TELEMETRY ?? "").trim().toLowerCase() === "on";
    console.log(`[beacon-studio] telemetry: ${enabled ? "on" : "off"}`);
    return { __TELEMETRY__: JSON.stringify(enabled) };
}

// A build has no assistant unless STUDIO_ASSISTANT=on.
function assistantFlag() {
    const enabled = (process.env.STUDIO_ASSISTANT ?? "").trim().toLowerCase() === "on";
    console.log(`[beacon-studio] assistant: ${enabled ? "on" : "off"}`);
    return { __ASSISTANT__: JSON.stringify(enabled) };
}

const brand = resolveBrand();
console.log(`[beacon-studio] brand: ${brand.name}`);

export default defineConfig({
    plugins: [brandPlugin(brand), tailwindcss(), sveltekit(), devtoolsJson()],
    define: {
        ...buildInfo(),
        ...telemetryFlag(),
        ...assistantFlag(),
        __BRAND__: JSON.stringify(brand.name)
    },
    resolve: {
        extensions: [".mjs", ".js", ".ts", ".svelte", ".json"],
        dedupe: ["apache-arrow"]
    },
    optimizeDeps: {
        esbuildOptions: {
            target: "esnext",
            supported: { "top-level-await": true }
        }
    },
    esbuild: {
        target: "esnext",
        supported: { "top-level-await": true }
    },
    build: {
        target: "esnext"
    },
    css: {
        devSourcemap: true
    },
    test: {
        environment: "jsdom",
        include: ["src/**/*.test.ts"]
    }
});
