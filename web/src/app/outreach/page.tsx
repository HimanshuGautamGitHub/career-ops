import { OutreachView } from "@/components/outreach/outreach-view";

export const dynamic = "force-dynamic"; // sessions and leads are read fresh per visit

export default function OutreachPage() {
  return <OutreachView />;
}
