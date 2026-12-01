# More than one candidate on one checkout (fork addition)

career-ops is single-candidate per data root: every User Layer file (`cv.md`,
`config/profile.yml`, `portals.yml`, `modes/_profile.md`, `data/`, `reports/`,
`output/`, ...) resolves under one folder (`DATA_CONTRACT.md` → "Custom Data
Directory"). This fork keeps that rule and runs one process per candidate, each
started with its own `CAREER_OPS_ROOT`.

## The design

**What a profile is on disk.** An ordinary data root in its own folder outside
the checkout: `~/career-ops-profiles/<name>/` (or under
`CAREER_OPS_PROFILES_DIR`). It holds the same files any data root holds, plus
one settings file, `.candidate-profile.json`, with the profile's web port.
Called a *candidate* profile because `config/profile.yml` and
`CAREER_OPS_PROFILE` already mean something else.

**`default` is the checkout's own data root.** Whatever the checkout resolved
before (today: the repo root, on port 3000, under the upstream launchd label)
is the `default` profile. It is listed and can be started; it is never created,
moved, copied or rewritten by the profile tooling.

**How the active one is chosen.** Per process, at start, by environment. The web
app and every core script read `CAREER_OPS_ROOT` once, so there is no switch
inside a running process. `candidate.mjs` starts each process with the right
variables and drops inherited ones (`CAREER_OPS_TRACKER`, `CAREER_OPS_PORTALS`,
...) so one candidate's shell exports cannot redirect another's files.

**What is otherwise one-per-checkout, and how each profile gets its own:**

| Shared thing | Default | Named profile |
|---|---|---|
| Data root | checkout's own | `CAREER_OPS_ROOT=~/career-ops-profiles/<name>` |
| Web port | 3000 | from `.candidate-profile.json` (3001, 3002, ...) |
| Next build dir (`next dev` refuses a second server in the same one) | `web/.next` | `BUILD_DIST=.next-<name>` |
| tsconfig Next rewrites for a new build dir | `web/tsconfig.json` | `CAREER_OPS_TSCONFIG=.next-<name>.tsconfig.json` (generated, git-ignored) |
| launchd label of the scheduled-scan worker | `io.career-ops.scheduled-scan` | `CAREER_OPS_SCHEDULE_LABEL=io.career-ops.scheduled-scan.<name>` |

Already per data root with no change: the scheduled-jobs store, its lock, tick
file and log (`{DATA_ROOT}/data/scheduled-jobs.*`), and the shared PDF server's
socket (named from a hash of the data root).

**How scheduled scans run per profile.** `candidate.mjs schedule <name> install`
runs the stock `install-scan-schedule.sh` with the profile's environment. The
script already bakes `CAREER_OPS_ROOT` into the job; the label hook gives the
job its own name and plist, so installing one never boots out another. The web
app started for that profile checks the same label for its status banner.

## Commands

Run from the checkout root.

```bash
node web/scripts/candidate.mjs create himanshu
```

Creates `~/career-ops-profiles/himanshu`, assigns the next free port and runs
`node doctor.mjs --json --init-templates` under it. Refuses a folder that
already exists.

```bash
node web/scripts/candidate.mjs web himanshu
```

Starts the web app for that profile in dev mode on its port. Add `start` for a
production server (builds into `web/.next-himanshu` first when there is no
build). Flags after `--` go to next.

```bash
node web/scripts/candidate.mjs web default
```

The same as `cd web && npm run dev`: the checkout's own data on port 3000.

```bash
node web/scripts/candidate.mjs schedule himanshu install
```

Installs that profile's 15-minute worker beside any other. `uninstall` removes
only that one.

```bash
node web/scripts/candidate.mjs list
```

```bash
eval "$(node web/scripts/candidate.mjs env himanshu)"
```

Points the current shell at the profile, for an agent CLI (`claude`, `codex`)
or a core script (`node scan.mjs`). `env default` clears it again.

## What is not supported

- **No in-app profile switcher.** The data root is read from the process
  environment in every route, library and spawned script. Switching per request
  would mean threading a profile through all of them, in upstream files. Use one
  browser tab per port.
- **Per-profile schedules on macOS only.** Linux cron uses one marked crontab
  line and Windows one task name; `schedule` refuses a named profile there
  rather than replace the first candidate's schedule.
- **The login service (`web-service.mjs`) is still one per machine** (label
  `io.career-ops.web`). It serves whichever data root it was installed with.
- **The install hint on the Scheduled scans page** names the stock script. In a
  named profile's app, use `candidate.mjs schedule <name> install` instead;
  running the stock script from a plain shell reinstalls the default schedule.
- **System Layer state in the checkout is shared**: `batch/batch-state.tsv` and
  report-number reservation live beside the code. Run a batch for one candidate
  at a time.
- **`.env` is not cleanly per profile.** Some settings are read from
  `{DATA_ROOT}/.env` (the remembered agent CLI, for one) and some scripts also
  load the checkout's `.env`. While the default profile's data root *is* the
  checkout, its `.env` can therefore reach a named profile's scripts. Put a
  profile's own keys in its `{DATA_ROOT}/.env` and check before relying on
  either direction.
- **Onboarding content is not created.** `create` copies the personalization
  templates only; `cv.md`, `config/profile.yml` and `portals.yml` come from
  onboarding in the app or an agent CLI.

## Upstream sync

New files: `web/scripts/candidate.mjs`, `web/src/lib/candidate-profiles.mjs`,
`web/tests/lib/candidate-profiles.test.mjs`, this document. Hooks in upstream
files, each one line that falls back to upstream's value when the variable is
unset:

- `web/scripts/install-scan-schedule.sh`, `web/scripts/uninstall-scan-schedule.sh`:
  `LABEL=${CAREER_OPS_SCHEDULE_LABEL:-io.career-ops.scheduled-scan}`
- `web/src/lib/scheduler-status.ts`: `LAUNCHD_LABEL` reads the same variable
- `web/next.config.mjs`: `typescript.tsconfigPath` from `CAREER_OPS_TSCONFIG`

`candidate-profiles.test.mjs` asserts all four are still present, so a merge
that drops one fails the suite.
