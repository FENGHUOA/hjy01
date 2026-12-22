import type { DocEntry, Overlay, PublicIndex } from './types';

function date(entry: DocEntry): number {
  const timestamp = Date.parse(entry.updatedAt);
  return Number.isFinite(timestamp) ? timestamp : Number.NEGATIVE_INFINITY;
}

export function byUpdatedAt(a: DocEntry, b: DocEntry): number {
  return date(b) - date(a) || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
}

export function mergeIndex(
  index: PublicIndex,
  overlays: Overlay[],
  acknowledged?: ReadonlySet<string>,
): { entries: DocEntry[]; confirmed: Overlay[] } {
  const entries = new Map(index.entries.map((entry) => [entry.path, entry]));
  const published = new Map(entries);
  const confirmed: Overlay[] = [];
  for (const overlay of overlays) {
    const { path, sha } = overlay.entry;
    const source = published.get(path);
    if (source?.sha === sha || acknowledged?.has(overlay.commit)) {
      confirmed.push(overlay);
      // If there are several overlays for this path, the last one wins, even
      // if the latest one has already been published.
      if (source) entries.set(path, source);
      else entries.delete(path);
    } else {
      entries.set(path, overlay.entry);
    }
  }
  return { entries: [...entries.values()].filter((entry) => !entry.deleted).sort(byUpdatedAt), confirmed };
}
