# run5k

My 5K sub-30 training app. It shows the plan from the Notion **Sessions** database (inside the "5K sub-30 training plan" page), which Claude's morning check-in keeps up to date from Strava.

- **Today**: the next run and the next strength session (with a pop-up that explains every exercise), each with Done and Missed.
- **Plan**: one week at a time, every day including rest and strength.
- **Progress**: runs and km so far, estimated VO2 max, running efficiency, Zone 2 pace, this week's km.
- **Paces**: time-trial and race targets.

There is no separate database: Notion is the database. A small API (`src/core.mjs`, no dependencies) holds the Notion key, reads the sessions and accepts a few updates from the app (status, swap confirmations). It runs on **Cloudflare Workers** (`src/worker.mjs`, recommended: free and never sleeps) or on **Node** (`server.js`, for Render or local use). `public/` is the installable app. The app keeps a copy of the last plan in the browser, so it still shows something if Notion or the server is slow.

## Set up

### 1. Notion integration
1. Go to https://www.notion.so/profile/integrations and create a new **internal** integration (name it `run5k`, your workspace). Capabilities: read content and update content.
2. Copy its secret (starts with `ntn_`). Keep it out of chat and git.
3. Open the **5K sub-30 training plan** page in Notion → `•••` → **Connections** → add `run5k`. This gives it access to the Sessions database on that page.

### 2. Deploy on Cloudflare Workers (free, no sleep)
1. Sign up at https://dash.cloudflare.com (free plan).
2. **Workers & Pages → Create → Import a repository** → connect GitHub → pick `run5k`.
3. Leave the build command empty. Deploy command: `npx wrangler deploy`. Save and deploy (it reads `wrangler.jsonc`).
4. In the new Worker: **Settings → Variables and Secrets → Add**, type **Secret**:
   - `NOTION_TOKEN`: the secret from step 1.
   - `PASSCODE`: anything you'll remember; the app asks for it once per device.
   `NOTION_DB_ID` is already set in `wrangler.jsonc`.
5. Open the `run5k.<your-subdomain>.workers.dev` URL. Every push to `main` redeploys.

Free plan: 100,000 requests a day, far more than one person needs.

### Alternative: Render
**New → Blueprint**, pick this repo (it reads `render.yaml`), set `NOTION_TOKEN` and `PASSCODE`. The free plan sleeps after about 15 minutes idle, so the first open can take up to a minute.

### 3. Put it on the phone
Open the URL in Chrome → menu → **Add to Home screen** → **Install**. It opens full screen like an app.

## Run locally
```
npm run mock   # fake Notion API on :4010
npm run dev    # Node version on :3000, passcode "letmein"
npm run dev:cf # Worker version on :8787; put NOTION_TOKEN=test-token, PASSCODE, NOTION_API=http://localhost:4010/v1 in .dev.vars
```

## What the app can change in Notion
Only these fields, and only on rows of the Sessions database: `Status`, `Date`, `Actual km`, `Pace s/km`, `Avg HR`, `Result`, `Swap with`. Everything else (the plan itself, rescheduling) is done by Claude's morning check-in.

## Notes
- VO2 max is estimated from pace and heart rate (ACSM running equation plus the Swain %HRmax relation, max HR about 194). It's a trend, not a lab value.
- Five wrong passcodes from one address lock it out for five minutes. On Workers this counter is per server instance, so it slows guessing rather than stopping it: pick a passcode of 6+ characters.
