import { listInboxItems } from "@/lib/db/inbox";

/** How many items are open, for the sidebar; reads what is stored without bringing PR items up to date. */
export function GET() {
  return Response.json({ open: listInboxItems({}).filter((i) => i.status === "open").length });
}
