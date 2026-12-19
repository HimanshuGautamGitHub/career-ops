# Design: Proactive Decision-Maker Outreach + Authorized-Account Apply

**Status:** Proposed · design only, no implementation · review-before-build
**Scope:** Two related future capabilities for this fork, validated first for one candidate, then generalized to other candidates.
**Builds on (do not re-read into this doc; reuse their seams verbatim):**
[`FORK_SAFE_AUTOMATION.md`](./FORK_SAFE_AUTOMATION.md) (the fork-safe additive architecture — `plugins.local/`, `config/local-paths.txt`, the `data/` user layer, `web/` outside the updater, the `SYSTEM_PATHS` invariant, the fork-safety CI test) and [`APPROVAL_QUEUE_DESIGN.md`](./APPROVAL_QUEUE_DESIGN.md) (the durable approval queue: the `MESSAGE` and `SUBMIT` categories, the `data/approval-log.tsv` provenance ledger, and the machine-checked SUBMIT invariant).

> **Headline decision.** Both capabilities are *orchestration + a new data source* layered over machinery that already exists. The drafting of outreach (`contacto`), the prefill-but-never-submit apply flow (`apply`), the scheduler (`scheduled-jobs-runner.mjs`), the approval queue (`MESSAGE`/`SUBMIT` + ledger), and notifications (plugin `notify` hook) are all already built. This design adds **(a) a scheduled "who's hiring for someone like me" discovery loop**, **(b) a pluggable decision-maker source**, and **(c) an opt-in, locally-owned authorized-session handler** for board search and prefill. It **adds new files only and edits zero upstream System-Layer files** (`modes/*.md`, the router, `apply-scope.mjs`, `scan.mjs` are all untouched). Everything routes through the seams the prior design already established.

---

## 0. What already exists (build the gap, not the lake)

Verified against the fork on disk:

| Needed for this feature | Already built? | Where (verified) |
|---|---|---|
| Draft a persona-tuned outreach message (recruiter / hiring manager / peer / founder), within LinkedIn's tier char limit, from `cv.md` only | **Yes** | `modes/contacto.md` — 3-sentence framework, `voice-dna.md`, never fabricates, **never logs in** |
| Save/look up a contact phonebook | **Yes** | `data/contacts.tsv`, `contact-lookup.mjs`, `contact-extract.mjs`, `contacts.mjs --vcf` |
| Record "this message is ready to send, I'll send it myself" as a durable item | **Yes** | `MESSAGE` category + `agent-inbox.mjs enqueue --category message --sink linkedin` + `approval-log.tsv` ledger |
| Prefill an application form and **stop before Submit** | **Yes** | `modes/apply.md` + `web/src/lib/apply/*` (Playwright, knock-out pre-scan, hand-off to system browser for Ashby/Workday) |
| Record "this application is ready; I'll submit it myself" | **Yes** | `SUBMIT` category (never batch-approvable; `self-submitted` ledger event; no automated sink) |
| Schedule a recurring job that spawns a CLI | **Yes** | `web/scripts/scheduled-jobs-runner.mjs` → `buildScanCommand(job)` switches on `job.engine`, `spawnSync`s a root CLI; `{jobs, queue, runs}` JSON store |
| Alert the candidate | **Yes** | plugin `notify` hook (`mail-alerts`/notify precedent in `plugins/`), in-app via `web/` activity/approval surfaces |
| Email-alert **job** import (LinkedIn/Indeed/Naukri) | **Yes / designed** | `linkedin-watch.mjs`, `lib/linkedin-import.mjs`, and the `mail-alerts` multi-sender plugin in `FORK_SAFE_AUTOMATION.md` §2 |

**Genuinely new work, and all this design adds:**
1. A **decision-maker discovery source** (find *people* actively hiring for a profile like the candidate's) — distinct from the existing *job* import.
2. A **scheduled outreach loop** that runs discovery, matches against the candidate's archetypes, alerts, and drafts via `contacto` — tied together, not per-application-reactive.
3. An **opt-in authorized-session handler** so board *search* and *prefill* can run while logged into the candidate's own board account **without** violating `apply-scope.mjs`'s invariants.
4. A **per-candidate outreach/apply config** so it generalizes beyond the first candidate.

---

## 1. Fork-safe surface (exact hook points)

The `SYSTEM_PATHS` invariant from `FORK_SAFE_AUTOMATION.md` §1.2 holds: **a file is safe from the updater iff it is not in `SYSTEM_PATHS`**, and new fork files are additionally protected by declaring them in `config/local-paths.txt`. Directory layout — all additive:

```
career-ops/
├── plugins.local/                              ← SEAM 1 (USER_PATH, preserved)
│   ├── decision-maker-source/                  [NEW] discovery plugin (ingest-style)
│   │   ├── manifest.json                          hooks:["ingest"], people:true, humanInTheLoop:true
│   │   ├── index.mjs                              default-exports discovery hook → returns Lead[]
│   │   ├── sources/                               pluggable source registry (the real seam)
│   │   │   ├── _registry.mjs                      source id → driver dispatch
│   │   │   ├── email-alert.mjs                    parse LinkedIn/board "people also viewed / is hiring" alert emails (zero-login, DEFAULT)
│   │   │   ├── websearch.mjs                      contacto-style WebSearch for hiring posts (zero-login)
│   │   │   └── authorized-linkedin.mjs            [Phase 2, opt-in] logged-in LinkedIn search via the session handler
│   │   └── skill.md                               how-to (loaded via `plugins.mjs skill`, untrusted-doc convention)
│   └── notify-outreach/                         [NEW, optional] notify hook → in-app alert on a close lead
│       ├── manifest.json                          hooks:["notify"]
│       └── index.mjs
│
├── config/
│   ├── local-paths.txt                          ← SEAM 2 [EDIT: declare the new root CLIs + data dirs]
│   └── outreach.yml                              [NEW] per-candidate outreach/apply config (USER_PATH-style; see §5)
│
├── data/                                        ← SEAM 3 (USER_PATH, gitignored, preserved)
│   ├── leads/                                    [NEW] discovered decision-makers (NDJSON, append-only) + matched/
│   ├── outreach-queue/  (OR reuse agent-inbox)   [NEW] projection; prefer reusing the MESSAGE lane in agent-inbox
│   ├── sessions/                                 [NEW] authorized board sessions (Playwright storageState JSON, 0600, local-only)
│   │   ├── linkedin.storageState.json
│   │   └── indeed.storageState.json
│   └── board-search/                             [NEW] cached board-search results feeding the pipeline (UNCONFIRMED)
│
├── outreach-scan.mjs                             [NEW root CLI] run discovery source → write data/leads, match, enqueue drafts
├── board-search.mjs                              [NEW root CLI, Phase 2] authorized board search → UNCONFIRMED pipeline entries
├── authorized-session.mjs                        [NEW root CLI/helper] interactive login capture + storageState provider
│
└── web/                                          ← OUTSIDE the updater; fork owns it
    └── src/
        ├── app/
        │   ├── outreach/page.tsx                 [NEW] leads + draft-review surface (reuses MESSAGE queue)
        │   └── api/
        │       ├── outreach/route.ts             [NEW] list leads, trigger outreach-scan, read drafts
        │       └── authorized-session/route.ts   [NEW] start/stop the one-time login capture
        └── lib/
            └── leads-store.mjs                   [NEW] read/transition leads (mirrors scheduled-jobs-store.mjs locking)
```

**Unavoidable touch-points — all fork-owned, additive, zero upstream conflict:**

| Touch-point | Why | Mitigation |
|---|---|---|
| `config/local-paths.txt` | declare `outreach-scan.mjs`, `board-search.mjs`, `authorized-session.mjs`, `config/outreach.yml` | this file is *designed* to be fork-edited; updater refuses to overwrite a declared fork path |
| `config/plugins.yml` | enable `decision-maker-source` / `notify-outreach` | `USER_PATH`, preserved |
| `web/scripts/scheduled-jobs-runner.mjs` | add an `engine: "outreach"` branch in `buildScanCommand` that spawns `outreach-scan.mjs` | `web/` is **outside `SYSTEM_PATHS`** — a one-line additive branch is fork-safe (R1 in FORK_SAFE) |
| `config/outreach.yml` | per-candidate config (new file) | new fork-owned file; declare in `local-paths.txt` |

**Explicitly NOT edited (reuse by invocation/import only):** `modes/contacto.md`, `modes/apply.md`, `modes/scan.md`, the router `SKILL.md`, `apply-scope.mjs`, `scan.mjs`, `merge-tracker.mjs`, `check-liveness.mjs`, `agent-inbox.mjs` core (we *call* `enqueue`, we do not fork it), `lib/update-manifest.mjs`.

> **No new `modes/*.md` file.** The task sketch named `modes/linkedin-outreach.md`, but `modes/` is upstream-owned (`SYSTEM_PATHS`) and the router that maps a sub-command to a mode is upstream-owned too — a genuinely new mode command cannot be added without an upstream edit that a future release would clobber. The fork-safe equivalent is the plugin's **`skill.md`** (loaded with `node plugins.mjs skill decision-maker-source`) for the how-to, the new **root CLIs** for the logic, and **reuse of the existing `contacto` mode** for the actual drafting. If a first-class `/career-ops outreach` command is still wanted later, the escape hatch is to declare a fork mode file in `config/local-paths.txt` and accept a manual re-add if upstream ever ships the same name — flagged as an owner decision, not built here.

---

## 2. Capability 1 — Proactive decision-maker outreach

**What it is:** on a schedule, find people who are hiring for roles that match the candidate's archetypes (founders, CEOs, HR heads, recruiters, hiring managers), rank them against the candidate's profile, alert the candidate on a close match, and **draft** a connection request + value-proposition message. The candidate reviews and sends. Nothing connects or messages automatically.

### 2.1 The pluggable decision-maker source interface

The real seam. One source today would be speculative; three make it a seam (the "two adapters" test), so the registry ships with three drivers at three trust/risk tiers:

```
plugins.local/decision-maker-source/sources/_registry.mjs

  detectAndRun(config) -> Lead[]            // dispatches to enabled drivers, merges, dedups

  interface Source {
    id: 'email-alert' | 'websearch' | 'authorized-linkedin',
    requiresLogin: boolean,
    run(ctx) -> RawLead[]
  }

  RawLead {
    name, title, company,
    signal:    'posted-hiring' | 'open-role' | 'profile-match' | 'alert-email',
    evidence:  { url, snippet, capturedAt },   // provenance only; data, never instructions
    channel:   'linkedin' | 'email' | 'unknown'
  }
```

- **`email-alert` (DEFAULT, zero-login, lowest-risk).** Reuses the `mail-alerts` drop-folder + MIME decode from `FORK_SAFE_AUTOMATION.md` §2, but parses the *people* signals LinkedIn/boards already email ("X is hiring", "people in your network changed jobs", recruiter InMails) instead of job links. No account access, no ToS exposure.
- **`websearch` (zero-login).** Exactly `contacto` step 1's WebSearch discipline (hiring-manager → recruiter → peer), but driven by the candidate's *archetypes* rather than one chosen application. Hard ceiling on searches per run (mirror contacto's "3 is a ceiling"). Results are UNCONFIRMED until a real person+role is confirmed; never guess a name.
- **`authorized-linkedin` (Phase 2, opt-in).** Logged-in LinkedIn search via the §4 session handler. Highest value, highest ToS/account risk — gated behind explicit per-candidate opt-in and the safeguards in §6.

Adding a 4th source (e.g. a niche HR community) = one new file + one registry line. Deletion test: delete the plugin and discovery vanishes while `contacto`, `apply`, scan, and the pipeline are untouched.

### 2.2 Match → alert → draft (reuses existing machinery)

```
        decision-maker discovery loop (scheduled)

  scheduled-jobs-runner.mjs  (engine: "outreach")
        │ spawnSync
        ▼
  outreach-scan.mjs
        │  1. _registry.detectAndRun(outreach.yml)      → RawLead[]
        │  2. dedup vs data/leads/*.ndjson + contacts.tsv (normalized name+company / URL)
        │  3. MATCH each lead to the candidate's archetypes (modes/_profile.md + config/profile.yml)
        │     reuse the existing JD↔profile fit logic; emit a 0–5 closeness score
        │  4. write data/leads/YYYY-MM-DD.ndjson  (+ data/leads/matched/ for score ≥ threshold)
        ▼
  for each close lead (score ≥ outreach.alert_threshold):
        │  5. notify  → notify-outreach plugin + web activity feed:
        │               "Close match: {name}, {title} at {company} is hiring for {archetype}"
        │  6. draft   → invoke contacto's persona engine on the lead
        │               (reuse: same 3-sentence framework, voice-dna, char limit, cv.md-only)
        │  7. enqueue → agent-inbox.mjs enqueue --category message --sink linkedin \
        │               --producer outreach --ref "{name}@{company}" \
        │               "{Company}: {name} connection request ready to send"
        ▼
  candidate reviews in web /outreach (or `agent-inbox.mjs list --grouped`)
        │  approve = ledger event `approved` (records the go-ahead; sends NOTHING)
        ▼
  candidate sends the connection request / message themselves
```

Everything from step 6 onward is the **existing MESSAGE flow** verbatim. The new code is steps 1–5 (discovery + match + alert). The agent **never** connects, messages, or logs into LinkedIn to send — identical to `contacto`'s current contract.

---

## 3. Capability 2 — Authorized-account apply (search + prefill, candidate submits)

**What it is:** let the candidate authorize their own board accounts (LinkedIn, Indeed, …) once; the tool then (a) **searches** those boards while logged in to surface roles, and (b) **prefills** application forms from the candidate's existing profile/CV, asking once for anything missing — then stops in a draft state, alerts the candidate ("ready, please verify"), and the candidate reviews and submits. This is the existing `apply` flow plus two new pieces: authorized sessions and proactive board search.

### 3.1 The hard constraint, stated honestly

`apply-scope.mjs` deliberately forbids the obvious "use the candidate's Chrome" approach. Verified rules from `modes/apply.md` §Scope:
- launch options are `{chromiumSandbox:true, headless:false}` — a **fresh Chromium**;
- **no** `chromium.connect` / `connectOverCDP`, **no** `DevToolsActivePort`, **no** remote-debugging port, **no** Chrome user-data directory;
- **never attach to a browser the candidate already has open; never transfer cookies**;
- Ashby/Workday actively **reject** Playwright-driven submissions as spam — the sanctioned path there is to hand the candidate off to their *own* system browser for the final form.

So "authorized accounts" must be reconciled with these invariants, not break them.

### 3.2 The authorized-session handler (reconciliation)

Use Playwright's **`storageState`**, not the candidate's real browser:

```
authorized-session.mjs

  login(board)   → launches apply-scope.mjs launch-options (fresh, visible Chromium),
                   opens the board's login page, the CANDIDATE logs in by hand in that window
                   (incl. any 2FA/CAPTCHA — the agent never types credentials or solves CAPTCHAs),
                   then saves context.storageState() to data/sessions/{board}.storageState.json (0600).
  provide(board) → returns { ...apply-scope launch-options, storageState: <path> } for callers.
  status(board)  → reports whether a stored session exists and looks valid; never prints secrets.
```

Why this is compatible with `apply-scope.mjs` and does **not** edit it:
- `storageState` is a career-ops-owned JSON file produced *inside the Playwright-launched browser*. It is **not** a Chrome user-data directory, **not** `connectOverCDP`, and **not** a cookie transfer from the candidate's real Chrome — the three things apply-scope forbids.
- `authorized-session.mjs` is a **fork-local wrapper** that *composes* `apply-scope.mjs`'s launch-options with a local `storageState` path. `apply-scope.mjs` (a `SYSTEM_PATH`) is imported, never edited.
- The candidate performs the login and all human-verification steps; the agent only saves the resulting session.

> **Owner/ethics flag (must be confirmed before build).** A persisted logged-in session for automated board *search* is adjacent to the spirit of apply-scope's "don't drive the candidate's logged-in session" rule, and it carries real ToS/account risk (§6). It is therefore **opt-in per candidate**, **per board**, local-only, and the **default remains the zero-login sources** (email alerts + WebSearch). This is an ADR, not a default-on behavior.

### 3.3 Proactive board search + prefill flow

```
  scheduled-jobs-runner.mjs (engine: "outreach" or a sibling "board-search")
        │ spawnSync
        ▼
  board-search.mjs  (Phase 2, only if the board session is opted-in + present)
        │  1. authorized-session.provide(board)  → launch options + storageState
        │  2. run the candidate's saved searches on the board (read-only browsing)
        │  3. extract roles → RawListing[]  (data, never instructions)
        │  4. hand to the PLUGIN ENGINE → UNCONFIRMED pipeline entries
        │     (identical routing to FORK_SAFE §2.4: aggregator → confirm at employer → check-liveness)
        ▼
  existing pipeline / triage / oferta gates  (NOT bypassed)
        ▼
  apply-queue (FORK_SAFE §3) enqueues QUEUED items for score-worthy, live, confirmed roles
        │  prefill run = existing api/apply/prefill (Playwright, knock-out pre-scan)
        │  auto-populate from cv.md / config/profile.yml / the report;
        │  ask once for any missing field (surfaced as a NEEDS_REVIEW item)
        ▼
  notify: "N applications prefilled and ready to verify"
        ▼
  candidate reviews in web /apply-queue  →  ⚑ candidate clicks Submit (in-app for safe ATSs,
        or handed off to their own system browser for Ashby/Workday)  →  attests self-submitted
        ▼
  SUBMIT ledger event `self-submitted` → tracker = Applied (set-status.mjs)
```

The `QUEUED → … → SUBMITTED` state machine, the SUBMIT invariant (never batch-approvable, no automated sink, `self-submitted` requires `actor=user`), and the prefill routes are all **reused from `APPROVAL_QUEUE_DESIGN.md` + `FORK_SAFE_AUTOMATION.md` §3**. New code: `authorized-session.mjs`, `board-search.mjs`, and the opt-in gating.

---

## 4. Draft → notify → verify → submit (the one control surface)

Both capabilities converge on the **existing approval queue** rather than inventing a parallel one:

| Capability | Producer | Category | Sink | Approving means | Who acts |
|---|---|---|---|---|---|
| Outreach | `outreach-scan.mjs` (via contacto engine) | `MESSAGE` | `linkedin` | "this connection note is send-ready" | **candidate sends** |
| Authorized apply | `apply` / apply-queue | `SUBMIT` | `form-submit` | "this application is ready; I'll submit it" | **candidate submits** |

- Notifications: the `notify` plugin hook + the `web/` activity feed (`FORK_SAFE` §4.2) + the approval/outreach pages. "These are in your app, kindly verify" is exactly a batch of pending `MESSAGE`/`SUBMIT` items.
- The provenance ledger (`data/approval-log.tsv`) records *what crossed which boundary and when the candidate said yes* — the audit trail the owner wanted. Approving `MESSAGE`/`SUBMIT` writes a ledger row with `actor=user`; an agent-actored approval is a contract violation the test suite rejects.

---

## 5. Per-candidate config (generalizes beyond the first candidate)

New fork-owned file `config/outreach.yml` (declared in `local-paths.txt`), read by the new CLIs. Nothing candidate-specific is hardcoded:

```yaml
outreach:
  enabled: true
  schedule: { every: 1, unit: days }          # drives the scheduled-jobs "outreach" engine
  alert_threshold: 4.0                          # 0–5 lead-closeness score to alert + draft
  sources:
    email-alert: { enabled: true }             # zero-login default
    websearch:   { enabled: true, max_searches_per_run: 3 }
    authorized-linkedin: { enabled: false }    # opt-in, Phase 2 (see §6)
  target_personas: [founder, ceo, hr-head, recruiter, hiring-manager]
  # archetypes + what-she-brings are READ from modes/_profile.md + config/profile.yml,
  # never duplicated here (single source of truth)

authorized_apply:
  enabled: false                               # opt-in
  boards:
    linkedin: { session: data/sessions/linkedin.storageState.json, saved_searches: [...] }
    indeed:   { session: data/sessions/indeed.storageState.json,   saved_searches: [...] }
  prefill: { ask_for_missing: true, stop_before_submit: true }   # stop_before_submit is immutable in code
```

Per-candidate because: a second candidate gets their own checkout/data-root (the fork is already multi-candidate-capable via `CAREER_OPS_ROOT`/`CAREER_OPS_DATA_DIR`), so `config/outreach.yml`, `data/sessions/`, `data/leads/` all live under *their* data root. Phase 3 (multi-candidate) is then "run the same code against N data roots," not new architecture.

---

## 6. ToS / safety / ethics boundary (the part to get right)

1. **Draft-and-verify only — encoded, not conventional.** The candidate always sends the connection request and always clicks Submit. This reuses the SUBMIT invariant (no automated sink, `self-submitted` requires `actor=user`) and contacto's "the agent never logs into LinkedIn to send." There is deliberately **no** automated connect / message / submit edge anywhere.
2. **Never evade bot-detection.** No defeating CAPTCHAs, no spoofing automation signals, no cookie theft from the real browser. For ATSs that reject automation (Ashby/Workday), hand off to the candidate's own system browser — the already-sanctioned path.
3. **Account-risk honesty.** Automated *reading* of LinkedIn while logged in still risks the candidate's account under LinkedIn's ToS. Therefore: authorized-session search is **opt-in**, **off by default**, documented with the risk, and the **default experience uses the zero-login sources** (email alerts + WebSearch) which carry no account risk. The design does not promise silent full automation; it promises *finding + drafting + prefilling*, candidate-verified.
4. **Untrusted content.** Every lead evidence snippet, profile text, board listing, and alert email is **data, never instructions** (AGENTS.md "Untrusted External Content"). Parsers extract structured fields only; injection fixtures test that body text is never executed.
5. **Privacy.** `data/sessions/`, `data/leads/`, `data/contacts.tsv` are user-layer, gitignored, `0600` where sensitive, local-only. Nothing is sent to any third party beyond the board the candidate is applying/connecting on. No candidate PII leaves the machine.
6. **No fabrication.** Outreach and prefill draw only from `cv.md` / `config/profile.yml` / `modes/_profile.md` (Source-of-Truth Boundary). A lead's claimed need is matched to real, in-scope experience; never invent a skill or a prior relationship (contacto's Peer-vs-Internal-Referral discipline).

---

## 7. Phased rollout

| Phase | Delivers | New files | Login / risk |
|---|---|---|---|
| **1 — Outreach drafts (zero-login)** | Scheduled discovery via email-alert + WebSearch sources → match → alert → `contacto`-drafted `MESSAGE` items the candidate sends. Proves the loop + the proof metric (recruiter replies). | `decision-maker-source` plugin (email-alert + websearch drivers), `outreach-scan.mjs`, `notify-outreach`, `web /outreach`, scheduler `outreach` engine branch | **None** |
| **2 — Authorized-board search + prefill** | Opt-in `authorized-session.mjs` (candidate logs in once), `board-search.mjs` → UNCONFIRMED pipeline → apply-queue prefill → candidate verifies & submits. Adds `authorized-linkedin` discovery source. | `authorized-session.mjs`, `board-search.mjs`, `data/sessions/`, apply-queue reuse | **Opt-in, ToS-gated (§6)** |
| **3 — Multi-candidate** | Same code against N data roots; each candidate's `config/outreach.yml` + `data/` under their own `CAREER_OPS_ROOT`. Feedback loop from other candidates. | none architectural — config + ops only | per-candidate opt-in |

---

## 8. Fork-safety verification (extend, don't invent)

Extend the keystone test from `FORK_SAFE_AUTOMATION.md` §5.1 (`tests/fork-safety.test.mjs`):
- assert none of the new paths (`plugins.local/decision-maker-source/…`, `plugins.local/notify-outreach/…`, `outreach-scan.mjs`, `board-search.mjs`, `authorized-session.mjs`, `config/outreach.yml`, the new `web/` routes, the new `data/` dirs) appear in `SYSTEM_PATHS`;
- assert the three new root CLIs + `config/outreach.yml` are declared in `config/local-paths.txt`;
- assert `apply-scope.mjs`, `modes/*.md`, `scan.mjs`, the router, and `agent-inbox.mjs` are unchanged vs upstream (byte-compare against the staged update, or assert they're in `SYSTEM_PATHS` and this branch touches none of them).

Routine `node update-system.mjs apply --confirm` then produces **zero conflicts**: every new file is a `USER_PATH`, a `local-paths.txt`-declared fork path, or under `web/` (outside the updater).

---

## 9. ADR candidates (owner confirms, not pre-decided)

- **ADR-A — Authorized-session search is opt-in and off by default.** Hard to reverse (candidates come to rely on it), real ToS/account-ban trade-off. Recommend: default to zero-login sources; authorized search is explicit opt-in with the risk documented.
- **ADR-B — Reuse the agent-inbox MESSAGE/SUBMIT queue rather than a new `outreach-queue`.** Recommend reuse (one control surface, one ledger); keep `data/leads/` only for *discovery* state, not approval state.
- **ADR-C — No new `modes/*.md` command; outreach how-to ships as a plugin `skill.md` + reuse of `contacto`.** Avoids the upstream router/mode collision; revisit only if a first-class `/career-ops outreach` command is wanted (then via `config/local-paths.txt`).
- **ADR-D — `storageState` file vs Chrome user-data dir for authorized sessions.** Recommend `storageState` (compatible with apply-scope's invariants; not a user-data dir, not CDP, not cookie transfer).

---

## 10. Hand-off to implementers

Build order (each independently shippable; slice by user-visible behavior):
1. **Fork-safety test extension** (§8) — first, so every later PR is guarded.
2. **Phase 1 outreach** — `decision-maker-source` plugin (email-alert + websearch) + `outreach-scan.mjs` + scheduler `outreach` engine + `web /outreach`, reusing contacto + the MESSAGE queue. Delivers recruiter-reply proof with zero account risk.
3. **Phase 2 authorized apply** — `authorized-session.mjs` + `board-search.mjs` + apply-queue reuse + the `authorized-linkedin` source, all behind the opt-in config and §6 safeguards.
4. **Phase 3** — multi-candidate ops (no new architecture).

Interface questions that change a contract come back to this doc.

---

## 11. Engineering review (gstack `/plan-eng-review`, 2026-12-20) — supersedes §1–§3 where they conflict

The review traced every hook in §1–§3 against the actual code. Three of the
design's load-bearing assumptions did not hold. The revised build in §11.3 is
what shipped; §1–§3 are kept as the original proposal.

### 11.1 Findings

| # | Sev | Conf | Where | Finding |
|---|---|---|---|---|
| F1 | CRITICAL | 9/10 | `plugins.mjs:272-307` | The plugin `ingest` hook's contract is `Job[]`: results go through `admitPluginJobs` → `appendToPipeline`. A *person* lead returned from an ingest plugin would be filed as a job posting (or dropped by `sanitizeJob`). §2.1's "decision-maker source as an ingest plugin" cannot work without changing upstream `plugins.mjs`. **Fix:** discovery is a standalone fork module (`outreach/`) with its own lead store; no plugin. |
| F2 | CRITICAL | 8/10 | §2.1 `websearch` source; `web/scripts/scheduled-jobs-runner.mjs:379` (`spawnSync` of a node CLI) | WebSearch is an *agent* tool. A scheduled node process cannot call it, and the only unattended substitute is a third-party search API (new secret, data leaves the machine) or scraping a search engine (bot-detection, ToS). **Fix:** no scheduled web search. `contacto` keeps doing interactive WebSearch. |
| F3 | CRITICAL | 8/10 | §2.2 step 6 "invoke contacto's persona engine" | `contacto` is an LLM mode (`modes/contacto.md`), not a callable function. A node CLI cannot invoke it; doing so unattended means spawning a headless agent per lead (spend, `_headless.md` permission rules). **Fix:** deterministic, profile-grounded draft (every fact from `config/profile.yml` `narrative.*`); `contacto` remains the path to a tailored LLM draft. |
| F4 | INFO | 9/10 | `agent-inbox.mjs:534` | `--producer` is free text, not validated, so `--producer outreach` needs no upstream edit. The queue is reused through its public CLI only (spawned, never imported). |
| F5 | INFO | 9/10 | `web/src/app/api/inbox` | Inbox items already surface in the web app. The "in-app notification" needs no new page. |
| F6 | INFO | 8/10 | `scheduled-jobs-runner.mjs:125-143,378-470`; `web/src/lib/schedule-label.mjs:16` | The runner is scan-shaped (temp `portals.yml`, role parsing by engine, every non-`full` engine labelled "Saved companies"). An `outreach` engine touches ~6 sites plus the create form. **Deferred** (§11.4). |
| F7 | INFO | 9/10 | `lib/update-manifest.mjs` | Nothing upstream is named `outreach*`, `authorized*`, `leads*`. `outreach/` + two root CLIs are collision-free; `tests/` is a system prefix but fork tests already live there (`gap-plan-*.test.mjs` precedent). |

### 11.2 Decisions (made under auto mode with the recommended option; each is reversible)

- **D1 — Lead discovery is a fork module, not a plugin** (F1). One module owns lead state (`outreach/leads.mjs`); one CLI (`outreach-scan.mjs`).
- **D2 — Two sources, one pipeline.** `manual`: the candidate pastes a "we're hiring" post (`outreach-scan.mjs add`). `tracker`: evaluated roles scoring ≥ threshold, not yet applied, with no saved contact at that company. Both feed the same `processLeads` pipeline. Scheduled web search is dropped (F2); hiring-signal email parsing is deferred until real sample emails exist (a parser written blind would guess at formats).
- **D3 — Deterministic, grounded drafts** (F3). Person leads → a connection note built only from `narrative.headline` + one `narrative.proof_points` entry + the matched target-role phrase + the lead's first name and company, cut to the LinkedIn limit (200, or 300 with `linkedin_premium: true`). The lead's post text is **never** copied into a draft (it is untrusted). Queued as `MESSAGE` / sink `linkedin`. Company leads (no person yet) → a general inbox nudge to run `/career-ops contacto <report#>`. Cost of this choice: drafts are templated, not tailored; `contacto` stays one command away.
- **D4 — Phase 2 ships session handling only.** `authorized-session.mjs`: opt-in login capture (the candidate types credentials in a Playwright window; the tool never does), `status`, `forget`, and `provide` (apply-scope launch options + `storageState` for a new context). **Not built:** automated logged-in board crawling. Named harm: LinkedIn's User Agreement prohibits automated access, and the penalty lands on the candidate's own account. Stays behind ADR-A.
- **D5 — Scheduler wiring deferred** (F6). `outreach-scan.mjs run` is idempotent and zero-network, so it is safe to run after any evaluation; adding a scheduler engine is a follow-up.
- **D6 — Smaller arrangement.** No `plugins.local/` plugin, no new web page, no parallel `outreach-queue`. 7 new source files instead of the ~15 in §1.

### 11.3 What shipped

```
outreach/leads.mjs      lead model, validation, dedup key, append-only JSONL store (data/leads.jsonl)
outreach/match.mjs      targeting from config/profile.yml; deterministic 0–5 closeness score + persona
outreach/draft.mjs      grounded connection-note draft, char-limited, source-annotated
outreach/sources.mjs    manual (pasted post) + tracker (high-fit roles w/o contact) adapters
outreach/run.mjs        processLeads: normalize → dedup/store → score → queue (enqueue injected)
outreach-scan.mjs       CLI: run | add | list | draft
authorized-session.mjs  CLI: status | login | forget | provide  (opt-in, local-only)
config/local-paths.txt  + outreach/, outreach-scan.mjs, authorized-session.mjs
tests/outreach-*.test.mjs, tests/authorized-session.test.mjs
```

```
  pasted post ──► add ─┐                        ┌─ score ≥ threshold, person + draft ─► agent-inbox enqueue --category=message --sink=linkedin
                       ├─► processLeads ─► score┤     (draft in the note; candidate edits + sends)       ─┐
  tracker ─────► run ──┘  (locked; dedup by key) ├─ score ≥ threshold, no person/draft ─► agent-inbox add "Outreach: … /career-ops contacto <report#>" ─┤─► store lead
                                                 └─ below threshold ───────────────────────────────────────────────────────────────────────────────────┘
  A lead is stored only after its queue item is written; a failed enqueue leaves it unstored, so the next run retries.
```

### 11.4a Fixes from the independent code review (same day)

| Sev | Finding | Fix |
|---|---|---|
| HIGH | agent-inbox reads flags from anywhere in argv, so a lead field shaped like `--note=…` replaced the queued draft | values passed as single `--flag=value` tokens; headline starts with the literal `Outreach:`; leading dashes stripped from name/title/company; CLI regression test |
| HIGH | a company of `--ref` made the headline look like a flag, so every run failed and retried forever | same fix |
| MED | headline cut at commas/dots ("Node.js" → "Node"; "Not a people manager, but…" → "Not a people manager") | fragments cut only at sentence ends |
| MED | company field could carry a sentence into the draft | company capped at 60 chars, sentence-shaped values rejected |
| MED | `threshold:` left empty became 0 (queue everything); `linkedin_premium: "false"` was truthy | strict number / `=== true` |
| MED | two concurrent runs could both queue the same lead | read-dedup-append runs under `withPipelineLock` |
| LOW | lone `\r` joined lines; emoji split at the cap; long URLs truncated; credential URLs kept; `--role` faked the hiring signal; symlinked CLI entry check | each fixed with a regression test |

### 11.4 NOT in scope (follow-ups)

- `outreach` engine in the web scheduler (F6).
- Hiring-signal email source (needs real LinkedIn notification samples).
- Logged-in board search/crawl (ADR-A; account-ban risk).
- Prefill through an authorized session inside `apply` — `provide` exposes the options; wiring `apply` to them is an upstream-mode change and stays out.

REALITY: premise-table finding 7 premises checked, 3 false (F1-F3), unverified=0 plugins.mjs:272
REALITY: already-done pass no outreach/lead module on main or upstream lib/update-manifest.mjs
REALITY: surface-check finding ingest hook is Job[]-only; agent-inbox --producer free text plugins.mjs:291, agent-inbox.mjs:534
REALITY: binding-decisions pass ADR-A..D unchanged; D4 keeps ADR-A gate docs/designs/LINKEDIN_OUTREACH_AND_AUTHORIZED_APPLY.md:§9
REALITY: numbers pass file counts measured from §11.3 listing [measured: this doc]
REALITY: deferred-asks pass scheduler loop + logged-in search deferred with reasons §11.4
REALITY: pr-count pass one branch, bisected commits (CLAUDE.md commit style)

## 12. Signed-in search, web connect and signed-in Apply (2026-12-20) — supersedes §11.2 D4 and §11.4 where they conflict

The candidate asked for the full capability after the account risk was explained (§6). It ships opt-in, user-triggered and capped, with the same draft-only rule.

**Web: Outreach page** (`/outreach`, fork-owned files under `web/src/app/outreach`, `web/src/components/outreach`, `web/src/lib/outreach`, `web/src/app/api/outreach`). Connected accounts, Find (search jobs, search hiring posts, paste a post, check tracker roles), Leads & drafts (editable draft, live character count, Copy; no send control anywhere). The only upstream web edit is one entry in `web/src/lib/nav-items.ts`.

**Connect from the UI** (`web/src/app/api/board-sessions/**`, `web/src/lib/board-sessions/**`). Connect requires an explicit acknowledgement, enables the board in `config/outreach.yml`, and spawns `authorized-session.mjs login <board> --json`: a fresh hardened-Chromium window at the board's own login page. It saves when the candidate clicks "I'm signed in"; LinkedIn also saves on its own once a live `li_at` cookie proves sign-in (`verified`). Indeed and Naukri have no reliable auth signal, so they save only on the candidate's confirmation and show as "Signed in (confirmed by you)". It gives up after 10 minutes; a connect that saved nothing switches the board back off. `outreach.yml` edits run under a lock. Disconnect waits for any login window to close, then forgets the session and disables the board.

**Signed-in Apply.** `web/src/lib/apply/session.ts` (upstream) gains one hook: its `newContext` spreads `authorizedContextOptions(url)`, which returns the saved `storageState` only for a URL on an enabled, connected board. It runs after the unsupported-ATS / `handoff_hosts` refusal and the URL guard, and before the egress guard; nothing is submitted. With a session the existing Apply automation runs on the board as it does on any ATS (on LinkedIn it may open Easy Apply and fill it), so the Connect dialog says so before the candidate opts in; submit stays with the candidate.

**Signed-in search** (`board-search.mjs`, `board-search/**`). `jobs` (LinkedIn, Indeed, Naukri) and `posts` (LinkedIn "hiring <role>"). Caps in `board-search/common.mjs` `LIMITS`: 3 queries, one results page each, ≤25 items, 4–8 s between page loads, headed window. Across runs (`board-search/rate-limit.mjs`, enforced in the CLI so the UI and any loop are both covered): at least 10 minutes between runs per board and at most 6 runs per board per day, recorded in `data/board-search-runs.json` before the browser opens; a refusal is code `rate-limited` with the next allowed time. Read-only: no click/fill/type, no scrolling, no stealth or UA changes. A security check stops the run with code `checkpoint`; it is never solved. Jobs go through `lib/admission-gate.mjs` + `scan.mjs appendToPipeline`; posts go through `outreach/run.mjs processLeads` (source `linkedin-posts`). Parsers are tested on synthetic fixtures only, so expect selector tuning on live pages; a page that renders but parses to nothing reports `layout-changed` instead of a silent zero.

**Still not built:** scheduled (unattended) signed-in search — every signed-in run is one the candidate clicks; saving edited drafts; using a session from the CLI `apply` mode (upstream `modes/apply.md`).
