<p align="center">
  <img src="apps/web/public/icon-192.png" width="112" height="112" alt="">
</p>

<h1 align="center">Logbook</h1>

<p align="center">
  <strong>A training and nutrition log that you and your AI assistant both write to.</strong><br>
  A phone web app and an MCP server on your own Cloudflare account, synced with Google Health.
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="License: MIT"></a>
</p>

<p align="center"><img src="docs/hero.webp" width="860" alt="Five Logbook screens: the day's overview, a four-day routine, nutrition against targets, a weekly summary image, and recovery signals"></p>

Logbook is for one person. You deploy your own copy, only your Google account can sign in, and your records are kept in your own database. The app's interface is in Japanese. The screenshots show made-up data.

## Features

- **Workouts that start from last time.** Pick an exercise and its sets come pre-filled from your previous session. Enter kg or lb, reps and RPE; warm-up sets stay out of the volume.
- **Personal records.** Each set of 12 reps or fewer gives an estimated one-rep max, and a new best is recorded when you save.
- **See what you've trained.** A calendar shows which muscles each day was for, and a body map shows how much work 16 muscle groups got in the last seven days, counting indirect work at a lower weight.
- **Meals against your targets.** Log calories, protein, fat, carbs, salt and fiber, save the meals you repeat as presets, and get a score for how closely the day matched your targets.
- **Recovery compared with your own normal.** HRV, resting heart rate, breathing rate, skin temperature and sleep are each compared with your past data. There is no verdict until there are 14 days to compare with.
- **An assistant that can read and write the log.** Connect Claude over MCP to log a meal from a photo, ask whether a lift has stalled, plan a routine, or write a weekly report that then appears in the app.
- **Synced with Google Health.** Sleep, heart and activity data come in every five minutes. Workouts, meals and weight go out as you save them.
- **Bad reception at the gym.** A new meal or workout that can't be sent is kept on the phone and sent when you're back online.
- **Images to share.** Turn a workout, a day of meals, a routine or a week into a picture.

<table>
  <tr>
    <td width="25%" valign="top"><img src="docs/workout.webp" alt="Recording a workout: sets of bench press with weight, reps and RPE, pre-filled from the last session"></td>
    <td width="25%" valign="top"><img src="docs/muscles.webp" alt="A four-week calendar of trained muscle groups above a front and back body map"></td>
    <td width="25%" valign="top"><img src="docs/meal.webp" alt="Recording a meal: presets, and four foods with calories, protein, fat, carbs, salt and fiber"></td>
    <td width="25%" valign="top"><img src="docs/weekly-report.webp" alt="A weekly report with an overall score, four area scores and written comments"></td>
  </tr>
  <tr>
    <td valign="top"><strong>Workout</strong>: last session's sets, ready to edit.</td>
    <td valign="top"><strong>Muscles</strong>: the past four weeks, and the last seven days on a body map.</td>
    <td valign="top"><strong>Meal</strong>: foods and presets.</td>
    <td valign="top"><strong>Weekly report</strong>: scored and written by the assistant.</td>
  </tr>
</table>

## What syncs with Google Health

| Data | Recorded in | To Google Health | From Google Health |
|---|---|---|---|
| Workouts | App, MCP | ✓ a summary | – |
| Meals | App, MCP | ✓ can be turned off | – |
| Weight, body fat | App, MCP, your devices | ✓ | ✓ |
| Sleep | Your devices | – | ✓ |
| Resting heart rate, HRV, SpO₂, VO₂ max, breathing rate, skin temperature | Your devices | – | ✓ |
| Steps, active calories | Your devices | – | ✓ daily totals |
| Blood pressure | App, MCP | – | – |
| Routines, weekly reports | MCP | – | – |
| Meal presets, nutrition targets | App, MCP | – | – |

Workouts and meals added to Google Health by other apps are not imported. Deleting a record in Logbook also tries to delete the copy it sent.

## Using it with an AI assistant

The MCP server has 37 tools: 23 only read, and 14 change something.

| | Tools |
|---|---|
| Record | `log_workout` `log_meal` `log_meal_photo` `log_preset` `log_weight` `log_blood_pressure` |
| Look up | `get_day` `get_smoking_daily` `get_recent_sessions` `get_exercise_history` `search_exercises` `autocomplete_foods` `get_settings` |
| Analyze training | `get_muscle_volume` `get_muscle_calendar` `get_training_frequency` `get_recent_prs` `get_plateau_indicators` |
| Analyze nutrition and recovery | `get_nutrition_status` `get_nutrition_score` `get_readiness` `get_meal_recovery_correlation` |
| Review the week | `get_weekly_summary` `get_week_review_data` `save_weekly_report` `get_weekly_report` `get_weekly_reports` |
| Plan | `get_routines` `get_routine` `save_routine` `delete_routine` `set_nutrition_target` |
| Presets and notes | `get_meal_presets` `save_meal_preset` `delete_meal_preset` `set_workout_note` |
| Undo | `delete_recent_log` |

- The assistant estimates the nutrition in a photo itself and sends only the numbers. Logbook never receives the image.
- The delete tools first return what would be deleted, and act only when called again with `confirm: true`. `delete_recent_log` reaches back to yesterday, or to the last three workouts.
- Weekly reports and routines are created only through the assistant; the app displays them.

## Set up

You need a Cloudflare account, a Google Cloud project, Node.js 22 or later, and pnpm 9.

**1. Get the code**

```sh
git clone https://github.com/tachibanayu24/google-health-sidecar.git
cd google-health-sidecar
pnpm install
```

**2. Create the Cloudflare resources**

There are two Workers, `ghsidecar-web` and `ghsidecar-mcp`, which share one D1 database and three KV namespaces. If your Cloudflare login has access to more than one account, first run `export CLOUDFLARE_ACCOUNT_ID=<your account ID>`. Then:

```sh
pnpm --filter @ghs/web exec wrangler login
pnpm --filter @ghs/web exec wrangler d1 create ghsidecar
pnpm --filter @ghs/web exec wrangler kv namespace create TOKENS
pnpm --filter @ghs/web exec wrangler kv namespace create CACHE
pnpm --filter @ghs/web exec wrangler kv namespace create LOCK
```

The committed configuration points at the author's database and namespaces, so replace the D1 `database_id` and the three KV `id`s with yours in `apps/web/wrangler.jsonc` and `apps/mcp/wrangler.jsonc`.

`FEATURE_GH_NUTRITION_PUSH` is in both files. Set it to `"false"` in both to keep meals out of Google Health.

**3. Create a Google OAuth client**

Enable the Google Health API in your Google Cloud project, and create an OAuth client of type "Web application" with two redirect URIs:

- `<PUBLIC_ORIGIN>/auth/callback` for signing in to the app, where `PUBLIC_ORIGIN` is the web Worker's URL, such as `https://ghsidecar-web.<your subdomain>.workers.dev`
- `http://127.0.0.1:8788/oauth/callback` for the one-time authorization in the next step

Publish the consent screen to production. While it's in testing, the refresh token expires after seven days.

**4. Authorize Google Health**

Copy `apps/web/.dev.vars.example` to `apps/web/.dev.vars`, which Git ignores, and fill in the client.

```sh
GH_NUTRITION_PUSH=1 pnpm --filter @ghs/tools oauth:bootstrap
```

Open the printed URL and approve. The tool then prints three `wrangler kv key put` commands; run them to store the tokens in your `TOKENS` namespace. Leave out `GH_NUTRITION_PUSH=1` if you turned meals off.

**5. Deploy the app**

```sh
pnpm --filter @ghs/web exec wrangler secret put GOOGLE_CLIENT_ID
pnpm --filter @ghs/web exec wrangler secret put GOOGLE_CLIENT_SECRET
pnpm --filter @ghs/web exec wrangler secret put SESSION_SIGNING_KEY   # any long random text
pnpm --filter @ghs/web exec wrangler secret put ALLOWED_EMAIL         # the one Google account that may sign in
pnpm --filter @ghs/web exec wrangler secret put PUBLIC_ORIGIN         # the web Worker's URL, no trailing slash
pnpm db:apply:remote   # creates the tables and the exercise catalog
pnpm --filter @ghs/web run deploy   # not "pnpm deploy", a different command
```

Open the URL on your phone, sign in, and add it to the home screen. Set your targets under the gear icon, along with your height, birth year and sex if you want an energy balance.

**6. Deploy the MCP server** (optional)

```sh
pnpm --filter @ghs/mcp exec wrangler secret put MCP_SHARED_SECRET   # any long random text
pnpm --filter @ghs/mcp exec wrangler secret put GOOGLE_CLIENT_ID
pnpm --filter @ghs/mcp exec wrangler secret put GOOGLE_CLIENT_SECRET
pnpm --filter @ghs/mcp run deploy
```

In Claude, add a custom connector with the URL `https://<your MCP Worker>/mcp?key=<MCP_SHARED_SECRET>`. Anyone who has that URL can read and change your log, so treat it like a password.

## How it works

```mermaid
flowchart LR
  APP["Phone web app"] -- "/api" --> WEB
  AI["Claude"] -- "MCP" --> MCP
  subgraph CF["Your Cloudflare account"]
    WEB["web Worker"] --> CORE["packages/core"]
    MCP["mcp Worker"] --> CORE
    CRON["Cron, every 5 minutes"] --> CORE
    CORE <--> D1[("D1")]
  end
  CORE -- "workouts, meals, weight" --> GH["Google Health API"]
  GH -- "sleep, heart, activity, weight" --> CORE
```

- **One write path.** The app and the MCP server call the same functions in `packages/core`, so a meal logged by the assistant is checked, stored and synced like one you typed.
- **Saved first, then sent.** A record goes into D1 before it's sent to Google Health. If sending fails, the record stays and the cron job tries again, giving up after eight failures. Errors that retrying won't fix, such as a missing permission, stop there, and the home screen shows a warning.
- **Pulling.** The same cron job rereads at least the last three days, since device data can arrive late, and skips records that Logbook sent itself. Pulling down on a screen syncs right away, at most once a minute.
- **Signing in to the app.** Google sign-in, limited to `ALLOWED_EMAIL`, then a session cookie that lasts 30 days. Set the optional `ALLOWED_SUB` secret to also check the Google account ID.
- **Access to the MCP server.** Every request needs the shared secret and must come from [Anthropic's outbound IP ranges](https://platform.claude.com/docs/en/api/ip-addresses), listed in `ANTHROPIC_OUTBOUND_CIDR`. To connect from anywhere else, set `ENFORCE_IP_ALLOWLIST` to `"false"` in `apps/mcp/wrangler.jsonc`; requests from other addresses are then only logged.

```
apps/web/        the app (React), its API (Hono) and the cron job
apps/mcp/        the MCP server
packages/core/   calculations, database, migrations, Google Health client
tools/           Google authorization and API checks, run locally
```

## Limitations

- One user per deployment. There are no accounts to add or share.
- The interface, the MCP tool descriptions and most error messages are in Japanese.
- Days and weeks follow Japan time (UTC+9), wherever you are.
- There's no food database. You or the assistant supply the nutrition values; the app suggests foods you've logged before.
- The app has no screen for adding exercises. The catalog of 56 comes from the migrations.
- MCP has no edit tools for logs. The assistant deletes a recent record and logs it again.
- Only new meals and workouts are kept while offline. Edits, weight and blood pressure need a connection.
- The recovery signals and calorie estimates are rough comparisons built on consumer devices, not medical advice.

## Development

Runs locally without a Cloudflare or Google account:

```sh
pnpm install
echo 'DEV_AUTH_BYPASS=1' >> apps/web/.dev.vars   # skips sign-in, on localhost only
pnpm db:apply:local
pnpm --filter @ghs/web dev                       # http://localhost:5173
```

To run the MCP server against the same local database, in a second terminal:

```sh
echo 'MCP_SHARED_SECRET=local' >> apps/mcp/.dev.vars
pnpm --filter @ghs/mcp dev --persist-to ../web/.wrangler/state --inspector-port 9230
# http://localhost:8787/mcp?key=local
```

Before sending a change:

```sh
pnpm typecheck
pnpm test
pnpm lint
pnpm --filter @ghs/web build
```

## License

[MIT](LICENSE).
