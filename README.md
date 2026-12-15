# Beacon Studio

Beacon Studio is a SvelteKit + Tauri application for Beacon data exploration.

## Developing

Install dependencies:

```bash
npm install
```

Run the web app in development mode:

```bash
npm run dev

# or start the server and open the app in a new browser tab
npm run dev -- --open
```

Run the desktop app (Tauri) in development mode:

```bash
npm run tauri:dev
```

## Building

Build the web app (static output):

```bash
npm run build
```

Build the web app for a subdirectory deployment (example: `beacon-wod.maris.nl/studio`):

```bash
BASE_PATH=//studio npm run build
```
```powershell
$env:BASE_PATH="/studio"; npm run build
```

Use `//` to prevent path lookup issues in bash.

Telemetry is off by default. Set `STUDIO_TELEMETRY=on` to send usage events to beacon-datalake.org:

```bash
STUDIO_TELEMETRY=on npm run build
```
```powershell
$env:STUDIO_TELEMETRY="on"; npm run build
```

A build without `STUDIO_TELEMETRY=on` sends nothing, and the settings page shows no telemetry settings.

The AI assistant (experimental) is off by default. Set `STUDIO_ASSISTANT=on` to put the assistant in the build:

```bash
STUDIO_ASSISTANT=on npm run build
```
```powershell
$env:STUDIO_ASSISTANT="on"; npm run build
```

A build without `STUDIO_ASSISTANT=on` holds no assistant code.

MARIS build, with telemetry on, the base path `/studio` and the AI assistant on:

```bash
STUDIO_TELEMETRY=on STUDIO_ASSISTANT=on BASE_PATH=//studio npm run build
```
```powershell
$env:STUDIO_TELEMETRY="on"; $env:STUDIO_ASSISTANT="on"; $env:BASE_PATH="/studio"; npm run build
```

Build with a brand (other fonts, colors, logo, text and links). A brand is a folder in `src/brands/`:

```bash
STUDIO_BRAND=example npm run build
```
```powershell
$env:STUDIO_BRAND="example"; npm run build
```

Without `STUDIO_BRAND`, the build uses `default`. See [src/brands/default/README.md](src/brands/default/README.md) to make a brand.

Build downloadable desktop executables (Tauri):

```bash
npm run tauri:build
```

## Running Production Build Locally

Preview the web production build locally:

```bash
npm run preview
```

## AI Assistant (experimental)

The assistant is a chat window in Studio. It helps you find data and build queries. Only a build with `STUDIO_ASSISTANT=on` holds it (see "Build").

### How it works

- Studio includes no model and pays for no model. Each user connects their own model server in the assistant settings: provider, base URL, model and token.
- The server must have an OpenAI-compatible API, and the model must be able to call tools. The providers are Ollama, LM Studio, OpenRouter and Custom.
- The browser sends the chat directly to the model server. No Studio server is between them.
- The model works through tools. It reads the Beacon nodes, tables and columns, and it fills the query builder or writes read-only SQL. It opens the map, table and chart views.
- The model cannot change data. All calls use the node token, and Beacon gives write rights only to the admin login.
- Each query that a tool sends waits for the approval of the user. The user can turn off each permission in the assistant settings.
- The assistant keeps the token encrypted in the browser (IndexedDB). It keeps the last 50 chats in the browser too. The assistant sends no telemetry.

### Connect a model

A browser sends a request to another server only when that server allows it (CORS). The assistant window has a help dialog ("How to connect a model") with the steps for each setup:

| Setup | When | What to do |
|---|---|---|
| Local model | Ollama or LM Studio on your computer | Ollama: set `OLLAMA_ORIGINS` to the Studio origin, then restart Ollama. LM Studio: turn on "Enable CORS". |
| Server with CORS | The model server allows the Studio origin, for example OpenRouter | Select the provider and save the token. |
| Local proxy | The model server does not allow CORS | Run Caddy on your computer. It forwards each request to the model server and adds the CORS headers. |

For the local proxy, the help dialog makes a Caddyfile for the address of your model server. Caddy then listens on `http://localhost:8010`. Use that address, with the path of the model server, as the base URL (for example `http://localhost:8010/v1`). Keep Caddy open while you use the assistant.

### Proxy in development

The dev and preview server can forward the model calls too. Set `STUDIO_ASSISTANT_PROXY` to the address of the model server:

```bash
STUDIO_ASSISTANT=on STUDIO_ASSISTANT_PROXY=https://api.example.org npm run dev
```
```powershell
$env:STUDIO_ASSISTANT="on"; $env:STUDIO_ASSISTANT_PROXY="https://api.example.org"; npm run dev
```

The server then forwards `/dev-proxy/assistant` to that address. In the assistant settings, select the provider Custom and use the base URL `http://localhost:<port>/dev-proxy/assistant/v1`. This proxy works only in `npm run dev` and `npm run preview`. A static build has no proxy.

## Docker

The image builds the app from this folder and serves it with nginx on port 80.

```bash
docker build -t beacon-studio .
docker run -p 8080:80 beacon-studio
```

Open `http://localhost:8080`.

The build takes these arguments:

| Argument | Default | Effect |
|---|---|---|
| `BASE_PATH` | empty | Serves the app from a subdirectory, for example `/studio`. |
| `STUDIO_TELEMETRY` | `off` | `on` sends usage events to beacon-datalake.org. |
| `STUDIO_BRAND` | `default` | The brand folder in `src/brands/`. |
| `GIT_COMMIT`, `GIT_BRANCH` | from `.git` | The commit link in the app. Set them only when the build folder has no `.git`, for example a zip download. |

Example for `https://example.org/studio`:

```bash
docker build --build-arg BASE_PATH=/studio -t beacon-studio .
```

In Git Bash, put `MSYS_NO_PATHCONV=1` before the command. Otherwise Git Bash changes `/studio` into a Windows path, and the build fails. The `//studio` form from the npm build does not work in a Docker argument.

```bash
MSYS_NO_PATHCONV=1 docker build --build-arg BASE_PATH=/studio -t beacon-studio .
```

Telemetry stays off unless you add `--build-arg STUDIO_TELEMETRY=on`.

Run it, and open `http://localhost:8080/studio/`:

```bash
docker run -p 8080:80 beacon-studio
```

The build writes these values into the app. To change a value, build the image again. `docker run -e` has no effect on them.

Add `--pull` to the build to get the latest patched `node` and `nginx` images.

## Quality Checks

```bash
npm run check
npm run lint
```

## Notes

- Static web output is generated in `build/`.
- `BASE_PATH` is read by `svelte.config.js` and should be set for subdirectory hosting.
- `STUDIO_TELEMETRY` is read by `vite.config.ts`. Only the value `on` turns telemetry on.
- `STUDIO_ASSISTANT` is read by `vite.config.ts`. Only the value `on` puts the AI assistant in the build. The build log shows `assistant: on` or `assistant: off`.
- `STUDIO_BRAND` is read by `scripts/brand.js`. The build log shows the active brand.


## Beacon client dependency:

The Beacon SDK comes from npm as [`@maris-development/beacon-client`](https://www.npmjs.com/package/@maris-development/beacon-client). `npm install` installs it with the other dependencies.

Its source is in the `beacon` repository, in [`beacon-clients/beacon-ts`](https://github.com/maris-development/beacon/tree/main/beacon-clients/beacon-ts).

## License

Beacon Studio is licensed under the Apache License 2.0. See [LICENSE](LICENSE).

The Beacon server has its own license (AGPLv3). Studio connects to a Beacon node over HTTP, so that license does not apply to Studio.
