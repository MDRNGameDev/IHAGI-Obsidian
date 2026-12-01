// Regenerate: find summary blocks whose extracted doc changed since the summary was written,
// and refresh them. Works bottom-up, so a change in characters/WREN.md refreshes Wren's summary
// in CHARACTERS.md first, which then makes the 3.3 summary in GDD.md stale too.

import type { DocSet } from "../linking/linker";
import { contentHash, findBlocks, replaceBlock } from "./blocks";
import type { SummaryRequest, SummaryResult } from "./extract";

export interface StaleBlock {
  parent: string;
  child: string;
}

/** Blocks whose child doc changed. Missing children are reported separately. */
export function staleBlocks(docs: DocSet): { stale: StaleBlock[]; missing: StaleBlock[] } {
  const stale: StaleBlock[] = [];
  const missing: StaleBlock[] = [];
  for (const [parent, md] of docs) {
    for (const b of findBlocks(md)) {
      const child = docs.get(b.src);
      if (child === undefined) missing.push({ parent, child: b.src });
      else if (contentHash(child) !== b.hash) stale.push({ parent, child: b.src });
    }
  }
  return { stale, missing };
}

/** Of the stale blocks, those whose child has no stale blocks of its own (safe to summarize now). */
export function readyToSummarize(stale: StaleBlock[]): StaleBlock[] {
  const parentsWithStale = new Set(stale.map((s) => s.parent));
  return stale.filter((s) => !parentsWithStale.has(s.child));
}

function titleOf(md: string, fallback: string): string {
  const h = md.match(/^# (.+)$/m);
  return h ? h[1].replace(/^.*? - /, "") : fallback;
}

/**
 * Refresh every stale summary. `summarize` is the AI step (one call per wave).
 * Returns the new doc set and which parents changed.
 */
export async function regenerate(
  docs: DocSet,
  summarize: (reqs: SummaryRequest[]) => Promise<SummaryResult[]>,
  maxWaves = 6,
): Promise<{ docs: DocSet; changed: Set<string>; missing: StaleBlock[] }> {
  const next: DocSet = new Map(docs);
  const changed = new Set<string>();
  let missing: StaleBlock[] = [];
  for (let wave = 0; wave < maxWaves; wave++) {
    const found = staleBlocks(next);
    missing = found.missing;
    const ready = readyToSummarize(found.stale);
    if (!ready.length) break;
    const reqs: SummaryRequest[] = ready.map((s) => {
      const md = next.get(s.child)!;
      return { id: `${s.parent}::${s.child}`, title: titleOf(md, s.child), type: "doc", content: md };
    });
    const results = await summarize(reqs);
    for (const r of results) {
      const [parent, child] = r.id.split("::");
      const md = next.get(parent);
      const childMd = next.get(child);
      if (md === undefined || childMd === undefined) continue;
      next.set(parent, replaceBlock(md, child, contentHash(childMd), r.summary));
      changed.add(parent);
    }
  }
  return { docs: next, changed, missing };
}
