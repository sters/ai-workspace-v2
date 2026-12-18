import { readLatestReviewFindings } from "@/lib/workspace/review-findings";

/** The newest review's findings off disk — no `gh` call, unlike a review's `findings`. */
export async function GET(_request: Request, { params }: { params: Promise<{ name: string }> }) {
  try {
    const name = decodeURIComponent((await params).name);
    if (name.includes("..") || name.includes("/") || name.includes("\\")) {
      return Response.json({ error: "Invalid workspace name" }, { status: 400 });
    }
    return Response.json(await readLatestReviewFindings(name));
  } catch (err) {
    return Response.json({ error: String(err) }, { status: 500 });
  }
}
