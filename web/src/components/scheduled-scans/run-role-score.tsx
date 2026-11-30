import { cn } from "@/lib/cn";

// Fork addition: the fit badge the scheduled auto-evaluation gives a role in
// the run history (run-history-panel.tsx).
export function RunRoleScore({ role }: { role: { score?: number; isMatch?: boolean } }) {
  if (typeof role.score !== "number") return null;
  return (
    <span
      className={cn(
        "mr-1.5 inline-block rounded px-1 py-0.5 font-mono text-[10px] font-semibold tabular-nums",
        role.isMatch
          ? "bg-emerald-500/15 text-emerald-800 dark:text-emerald-400"
          : "bg-surface-hover text-faint",
      )}
    >
      {role.score.toFixed(1)}
      {role.isMatch ? " match" : ""}
    </span>
  );
}
