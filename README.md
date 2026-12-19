# run5k

My 5K sub-30 training app. It shows the plan from the Notion **Sessions** database (inside the "5K sub-30 training plan" page), which Claude's evening check-in keeps up to date from Strava.

- **Today**: the next run, with Done and Missed.
- **Plan**: one week at a time, every day including rest and strength.
- **Progress**: runs and km so far, estimated VO2 max, running efficiency, Zone 2 pace, this week's km.
- **Paces**: time-trial and race targets.

There is no separate database: Notion is the database. `server.js` is a small Node server (no dependencies) that holds the Notion key, reads the sessions, accepts a few updates from the app (status, swap confirmations) and serves `public/index.html`. The app keeps a copy of the last plan in the browser, so it still shows something if Notion or the server is slow.

## Set up

### 1. Notion integration
1. Go to https://www.notion.so/profile/integrations and create a new **internal** integration (name it `run5k`, your workspace). Capabilities: read content and update content.
2. Copy its secret (starts with `ntn_`). Keep it out of chat and git.
3. Open the **5K sub-30 training plan** page in Notion → `•••` → **Connections** → add `run5k`. This gives it access to the Sessions database on that page.

### 2. Deploy on Render
1. In Render: **New → Blueprint**, pick this repo (it reads `render.yaml`). Or **New → Web Service** with start command `node server.js`.
2. Set the environment variables:
   - `NOTION_TOKEN`: the secret from step 1.
   - `PASSCODE`: anything you'll remember; the app asks for it once per device.
   - `NOTION_DB_ID` is already set to the Sessions database.
3. Deploy, then open the `.onrender.com` URL.

On Render's free plan the server sleeps after about 15 minutes idle; the first open after that takes up to a minute to wake. The app shows the saved plan straight away and refreshes when the server answers.

### 3. Put it on the phone
Open the URL in Chrome → menu → **Add to Home screen**.

## Run locally
```
npm run mock   # fake Notion API on :4010
npm run dev    # app on :3000, passcode "letmein"
```

## What the app can change in Notion
Only these fields, and only on rows of the Sessions database: `Status`, `Date`, `Actual km`, `Pace s/km`, `Avg HR`, `Result`, `Swap with`. Everything else (the plan itself, rescheduling) is done by Claude's evening check-in.

## Notes
- VO2 max is estimated from pace and heart rate (ACSM running equation plus the Swain %HRmax relation, max HR about 194). It's a trend, not a lab value.
- Five wrong passcodes from one address lock it out for five minutes.
