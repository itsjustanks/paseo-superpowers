import type { PaseoApi } from "@getpaseo/client";
import { withDeadline } from "./memories/run";

// Diagnostics reuse the matcher's metadata index. No additional directory
// walks, prompt contents, skill names or filenames are stored in this cache.
export function createSkillFootprint() {
  const counts = new Map<string, { at: number; locations: number; extra: number; partial: boolean }>();
  return {
    record(id: string, paths: ReadonlyMap<string, ReadonlySet<string>>, partial: boolean) {
      let locations = 0;
      for (const set of paths.values()) locations += set.size;
      counts.delete(id);
      counts.set(id, { at: Date.now(), locations, extra: locations - paths.size, partial });
      if (counts.size > 64) counts.delete(counts.keys().next().value!);
    },
    read(id: string) {
      const sample = counts.get(id);
      if (!sample || Date.now() - sample.at > 60_000) return undefined;
      const { locations, extra, partial } = sample;
      return { locations, extra, partial };
    },
    clear() { counts.clear(); },
  };
}
export type SkillFootprint = ReturnType<typeof createSkillFootprint>;

export async function instructionFootprint(paseo: PaseoApi) {
  try {
    const { config } = await withDeadline(paseo.config.get(), "instruction counts", 2000);
    const text = (config as { appendSystemPrompt?: unknown })?.appendSystemPrompt;
    if (typeof text !== "string" || text.length > 250_000) return;
    const unique = new Set<string>();
    let repeated = 0;
    for (const row of text.split("\n")) {
      const line = row.trim();
      if (line.length < 32) continue;
      if (unique.has(line)) repeated += line.length;
      unique.add(line);
    }
    return { characters: text.length, repeated };
  } catch {
    return undefined;
  }
}
