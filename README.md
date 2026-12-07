# @jurstv/pi-openrouter-stats

A Pi extension that groups OpenRouter requests by Pi session and shows account and session usage in Pi's existing footer.

Source repository: [github.com/jurStv/pi-openrouter-stats](https://github.com/jurStv/pi-openrouter-stats).

## Demo

![Pi footer showing OpenRouter account spend, session spend, credits, and free quota](./assets/openrouter-footer-demo.png)

## Features

- Adds the active Pi session ID as OpenRouter's `session_id` on requests sent through the `openrouter` provider. OpenRouter uses it for log grouping and sticky routing.
- Extends the default footer with account spend, current-session spend, remaining credits, and free-model daily request usage. It does not replace Pi's footer.
- Shows `OR (loading)` while remote stats are being fetched and `OR (error)` after a credential, endpoint, or schema-validation failure. One-line UI notifications describe the problem; `/openrouter-usage` shows a refreshed detailed report.
- Uses only OpenRouter's documented endpoints for remote stats; it does not copy conversation content into stats requests or send telemetry to a separate service.

## Requirements

- A current Pi CLI that supports extension packages and the `before_provider_request` extension hook.
- Node.js 22.19 or newer, matching Pi's runtime requirement.
- An OpenRouter inference API key configured for Pi's `openrouter` provider.
- A **read-only OpenRouter Management API key** for account-wide spend and remaining credits.

## Install

After the package is published, install it for your user:

```sh
pi install npm:@jurstv/pi-openrouter-stats
```

To pin an exact release:

```sh
pi install npm:@jurstv/pi-openrouter-stats@0.1.3
```

If migrating from the former single-file global extension, move `~/.pi/agent/extensions/openrouter-session-stats.ts` out of Pi's extension directory before installing this package. Otherwise both copies will run.

```sh
mv ~/.pi/agent/extensions/openrouter-session-stats.ts ~/.pi/agent/extensions/openrouter-session-stats.ts.bak
```

Restart Pi or run `/reload` after installing. To test the extension from a checkout without installing it:

```sh
pi --no-extensions -e ./src/index.ts
```

## Configure authentication

### OpenRouter inference key

Configure the regular OpenRouter API key through Pi's normal provider-auth flow. The extension asks Pi for the `openrouter` provider credential; it does not parse or log that key itself.

### Read-only Management API key

The extension uses `GET /api/v1/credits` for account-wide totals. OpenRouter requires a Management API key for this endpoint. Create a **read-only** Management API key for monitoring/reporting, then add it to `~/.pi/agent/auth.json` under the dedicated `openrouter-management` entry:

```json
{
  "openrouter": {
    "type": "api_key",
    "key": "<your regular inference key>"
  },
  "openrouter-management": {
    "type": "api_key",
    "key": "<your read-only management key>"
  }
}
```

Merge the new entry into the existing file; preserve any other providers already configured. On Unix-like systems, restrict the file to its owner:

```sh
chmod 600 ~/.pi/agent/auth.json
```

The extension schema-validates the `openrouter-management.type` and `.key` fields, refuses to use a Unix auth file with any group/other permission bits, and reports validation failures in one line without echoing values. OpenRouter API responses are schema-validated too. It never prints either key.

Without the Management key, `/key` can still supply free-model quota data, but account-wide spend and remaining credits are unavailable. A normal inference key is not a substitute for the Management key on `/api/v1/credits`.

## What the numbers mean

- **Total spend** and **remaining credits** come from `/api/v1/credits`; they cover the OpenRouter account, not just Pi. Remaining credits are `total_credits - total_usage`.
- **Free daily quota** comes from `/api/v1/key` and is shown as requests used/limit, with remaining requests in `/openrouter-usage`.
- **Current-session spend** is summed from cost values Pi has recorded on the active session branch. It can be unavailable or incomplete when a provider does not report costs.
- The OpenRouter `session_id` is the Pi session ID. OpenRouter uses session IDs for observability grouping and sticky provider routing, which may affect provider selection within that session.

The footer shows a compact status. Run `/openrouter-usage` for a refreshed, multi-line report including endpoint errors and quota remaining.

## Security

Pi extensions run with the permissions of the Pi process. This extension reads the Management key from `~/.pi/agent/auth.json` and sends it as a Bearer token only to OpenRouter's HTTPS `/api/v1/credits` endpoint. The regular inference key is resolved through Pi and used for `/api/v1/key`. The extension never logs credentials or places them in the session. OpenRouter inference requests still contain the conversation as handled by Pi; this extension adds only `session_id` to those requests.

A read-only Management key limits what a leaked key can do; it does not make a plaintext credential safe from malicious code running as your user. Do not install untrusted Pi extensions or run Pi with account credentials in an untrusted environment. Use a low spend limit for inference keys and keep the Management key out of projects or sandboxes that do not need it. See [SECURITY.md](./SECURITY.md) for vulnerability reporting guidance.

## Development

```sh
bun install
npm test        # Vitest
bun run test    # Vitest through Bun
npm run lint    # Oxlint
npm run check   # TypeScript
npm pack --dry-run
```

Effect 4.2.1 is a runtime dependency. The extension uses Effect for cancellable concurrent requests and timeouts, Effect Schema for auth/API validation, `Result` for independent endpoint failures, and `Option` for unavailable metrics. See the [Effect documentation](https://effect.website/docs).

## Publishing

This is a public scoped package. The manifest sets `publishConfig.access` to `public`; inspect the tarball before publishing:

```sh
npm pack --dry-run
npm publish --access public
```

The CI workflow checks Node and Bun tests, type-checks the extension, and inspects package packing on pushes and pull requests. `publish.yml` publishes a GitHub Release to npm using OIDC; it requires no `NPM_TOKEN` secret.

To enable publishing, configure **Trusted Publisher** in the npm package settings for GitHub Actions with owner `jurStv`, repository `pi-openrouter-stats`, and workflow file `publish.yml`. Then commit and push a version bump, create a GitHub Release whose tag exactly matches the package version (for example, `v0.1.3`), and the workflow publishes it. Keep npm 2FA enabled for account security.

Pi package discovery uses the `pi.extensions` manifest entry. The `pi-package` keyword makes the package eligible for Pi's package gallery; it is not required for direct installation.

## References

- [Pi Packages](https://docs.pi.dev/latest/packages)
- [Pi Extensions](https://docs.pi.dev/latest/extensions)
- [npm: scoped public packages](https://docs.npmjs.com/creating-and-publishing-scoped-public-packages/)
- [npm: `package.json` fields](https://docs.npmjs.com/cli/v11/configuring-npm/package-json)
- [npm: `npm publish`](https://docs.npmjs.com/cli/v11/commands/npm-publish)
- [npm: publishing 2FA](https://docs.npmjs.com/requiring-2fa-for-package-publishing-and-settings-modification/)
- [npm: trusted publishers](https://docs.npmjs.com/trusted-publishers)
- [npm: `npm pack`](https://docs.npmjs.com/cli/v11/commands/npm-pack)
- [Vitest](https://vitest.dev/guide/)
- [Oxlint](https://oxc.rs/docs/guide/usage/linter.html)
- [Bun publish](https://bun.sh/docs/pm/cli/publish)
- [OpenRouter: current API key](https://openrouter.ai/docs/api/api-reference/api-keys/get-current-api-key)
- [OpenRouter: remaining credits](https://openrouter.ai/docs/api/api-reference/credits/get-remaining-credits)
- [OpenRouter: Management API keys](https://openrouter.ai/docs/guides/overview/auth/management-api-keys)
- [OpenRouter: chat completion and `session_id`](https://openrouter.ai/docs/api/api-reference/chat/create-a-chat-completion)
