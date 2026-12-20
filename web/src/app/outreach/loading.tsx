import { pageFrameWidthClass } from "@/components/page-frame";
import { Skeleton } from "@/components/ui/skeleton";

// Mirrors outreach-view.tsx: a serif title, three board rows, the find
// panels, then lead cards.
export default function OutreachLoading() {
  return (
    <div className={`mx-auto px-5 py-8 md:px-8 ${pageFrameWidthClass.default}`} aria-label="Loading outreach">
      <Skeleton className="h-9 w-44" />
      <Skeleton className="mt-3 h-4 w-full max-w-lg" />
      <div className="mt-8 grid gap-2.5">
        {Array.from({ length: 3 }, (_, i) => (
          <Skeleton key={i} className="h-16 w-full" style={{ animationDelay: `${i * 80}ms` }} />
        ))}
      </div>
      <Skeleton className="mt-10 h-28 w-full" />
      <div className="mt-8 grid gap-3">
        {Array.from({ length: 3 }, (_, i) => (
          <Skeleton key={i} className="h-36 w-full" style={{ animationDelay: `${i * 90}ms` }} />
        ))}
      </div>
    </div>
  );
}
