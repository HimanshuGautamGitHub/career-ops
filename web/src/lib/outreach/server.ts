// Server-side glue for the Outreach routes. Fork-owned.
//
// outreach-scan.mjs (add/run/list) runs through runCoreCli, the app's bounded
// execFile wrapper. board-search.mjs runs as a background child tracked by the
// search-job registry, because a polite board search outlasts a request.
// Every child is spawned with an argv array: no shell ever sees a value.
import { spawn } from "node:child_process";
import fs from "node:fs";
import { NextResponse } from "next/server";
import { careerOpsRoot, rootScript } from "@/lib/career-ops";
import { runCoreCli, type CliResult } from "@/lib/core-cli";
import { resolveCodeRoot } from "@/lib/core/code-root.mjs";
import { coreProfileEnv } from "@/lib/core/profile-path.mjs";
import { unsafeDataRootMessage } from "@/lib/core/data-root.mjs";
import { createSearchJobs, type ChildLike } from "@/lib/outreach/search-jobs.mjs";

export const OUTREACH_SCRIPT = "outreach-scan";
export const BOARD_SEARCH_SCRIPT = "board-search";

/** A JSON error response when the data root is unusable, else null. */
export function dataRootProblem(): NextResponse | null {
  try {
    careerOpsRoot();
    return null;
  } catch (err) {
    const unsafe = unsafeDataRootMessage(err);
    if (!unsafe) throw err;
    return NextResponse.json({ error: unsafe }, { status: 400 });
  }
}

export function scriptMissing(script: string): boolean {
  return !fs.existsSync(/* turbopackIgnore: true */ rootScript(script));
}

export function runOutreachCli(args: string[]): Promise<CliResult> {
  return runCoreCli(OUTREACH_SCRIPT, args);
}

function spawnBoardSearch(args: string[]): ChildLike {
  return spawn(process.execPath, [rootScript(BOARD_SEARCH_SCRIPT), ...args], {
    cwd: resolveCodeRoot(process.cwd(), process.env),
    env: coreProfileEnv(careerOpsRoot()),
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  }) as unknown as ChildLike;
}

type Registry = ReturnType<typeof createSearchJobs>;
const globalStore = globalThis as typeof globalThis & { __coOutreachSearchJobs?: Registry };

/** One registry per server process, kept across dev hot reloads. */
export function searchJobs(): Registry {
  globalStore.__coOutreachSearchJobs ??= createSearchJobs({ spawnSearch: spawnBoardSearch });
  return globalStore.__coOutreachSearchJobs;
}
