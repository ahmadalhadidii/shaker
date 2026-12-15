# Shaker Khulief website

A bilingual site with static assets and a Cloudflare Worker for publication registrations and downloads. The Worker verifies a Cloudflare Turnstile challenge and calls a restricted Google Apps Script integration. The [publication setup guide](integration/BOOK-DOWNLOAD-SETUP.md) covers staging, credentials and cutover.

## Build and verify

Use Node.js 22 or later. Run `node build.mjs` from the project root, then `node --test`. Run `npx wrangler@4.173.1 dev` to serve the build with Cloudflare routing and headers.

The build generates an explicit public allowlist in `dist/`. The default output is noindex. A non-main Cloudflare CI branch generates noindex output without a widget by default. On an independently access-restricted staging Worker, set SITE_PREVIEW=1 and provide its own TURNSTILE_SITE_KEY to exercise publication registration without generating production metadata. On the production Worker Builds branch, set the public build variables `SITE_ORIGIN` and `TURNSTILE_SITE_KEY`. The origin must be the confirmed Shaker HTTPS origin without a trailing slash. Configure the runtime settings separately using the setup guide. Use the project root, `node build.mjs` as the build command, and Wrangler for deployment. This integration requires Workers routing at `/api/publications`.

Limit Cloudflare's GitHub App access to the intended repository. Protect preview deployments separately and confirm the custom domain, HTTPS enforcement, certificate and apex/www redirect before release.
