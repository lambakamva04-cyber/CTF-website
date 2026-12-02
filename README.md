# Cut Through Faster

Seven deployables live in this repository.

| Directory | What it is | Deploys to |
| --- | --- | --- |
| `ctf-website/public/` | Marketing site — the public `cutthroughfaster.com` page | Cloudflare Workers, the `throbbing-disk-fd8d` Worker (on merge to `main`, see [Deploys](#deploys)) |
| `app/` | Client control platform — where clients watch their AI receptionist, take calls over, and read transcripts | Cloudflare Workers (on merge to `main`) |
| `demo/` | Personalised demo pages — one link per cold-email prospect, who talks to Hope live in the browser | Cloudflare Workers (on merge to `main`) |
| `omg-website/` | Client site for OMG – Oh! My Glam (makeup and hair): price list, gallery, booking calendar, reviews and an admin page, on a Worker with a D1 database ([README](omg-website/README.md)) | Cloudflare Workers, the `omg-oh-my-glam` Worker (`npm run setup:omg` from the repo root the first time, `npm run deploy:omg` after that) |
| `tools/lexi-desk/`, `tools/lexi-android/` | Lexi Control: a personal page and Android app for Volkano Lexi headphones (EQ, button tester, command-channel check). Not part of the CTF product | Cloudflare Workers, the `lexi-desk` Worker on workers.dev, with the app built by CI and served at `/lexi-control.apk` (on merge to `main`) |
| `tools/subscriptions/` | Subscription Sweep: a personal page that finds subscriptions in Gmail (read in the browser), Google Pay exports and bank CSVs, and links to each cancel page. Not part of the CTF product | Cloudflare Workers, the `subscriptions` Worker on workers.dev (on merge to `main`). Needs a Google OAuth Client ID in `public/config.js` |
| `infra/n8n/` | Self-hosted n8n for back-office automation, published through a Cloudflare Tunnel with no inbound ports open | Your own Ubuntu VPS ([runbook](infra/n8n/README.md)) |

The control platform is the product clients log into. It has its own
[README](app/README.md) covering the deploy runbook, how to connect a client's
Vapi assistant, and the security model.

The demo pages are the top of the funnel: a cold email carries one link, the
prospect taps one button and talks to Hope, already primed with their practice's
details. Its [README](demo/README.md) covers the single-assistant rule, the
spend caps and how to read the click-to-talk numbers.

## Deploys

Merging a pull request to `main` publishes the marketing site, the control
platform and the demo pages: [`.github/workflows/deploy.yml`](.github/workflows/deploy.yml)
deploys whichever of the three changed. The platform's tests run and any new
database migrations are applied before it goes out. To redeploy without a
change, open **Actions → Deploy → Run workflow** and pick one or all.

It needs two repository secrets, set once under **Settings → Secrets and
variables → Actions**:

- `CLOUDFLARE_API_TOKEN`: a Cloudflare API token made from the *Edit Cloudflare
  Workers* template, with **Account → D1 → Edit** added.
- `CLOUDFLARE_ACCOUNT_ID`: the Account ID on the Cloudflare dashboard's Workers
  & Pages overview.

The OMG site deploys through its own Cloudflare build ([README](omg-website/README.md)).
The commands below still deploy any of them by hand.

## Quick reference

```bash
# Marketing site
npm install
npm run deploy

# OMG – Oh! My Glam client site
npm run setup:omg     # first time: database, deploy, admin password
npm run deploy:omg    # after that

# Control platform
cd app
npm install
npm run dev:worker    # API on :8787
npm run dev           # dashboard on :5173
npm test
npm run deploy

# Demo pages
cd demo
npm install
npm run dev           # demo on :3000
npm run seed          # a test prospect to open
npm run preview       # the real Worker, under wrangler
npm run deploy

# Automation host (on the VPS, not here)
cd infra/n8n
./scripts/bootstrap.sh      # Docker, .env, encryption key, start n8n
./scripts/setup-tunnel.sh   # cloudflared, tunnel, DNS, systemd service
./scripts/status.sh         # check every layer, with the fix for anything broken
```
