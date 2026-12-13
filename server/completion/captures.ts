import { createHash } from "node:crypto";
import { fingerprintImage, loadTurnImage } from "../visual-compare";
import type { Capture } from "./turn";

type Source = { agentId: string; cwd: string; path: string; hash: string };

// Keep only capabilities, scoped to the chat and bytes at turn end. Full image
// data stays out of the published row, retained metadata and provider prompts.
export class CaptureIndex {
  private readonly entries = new Map<string, Source>();
  constructor(private load = loadTurnImage) {}

  async record(agentId: string, cwd: string, capture: Capture) {
    const image = await this.load(agentId, cwd, capture.path);
    const { hash } = fingerprintImage(image);
    const id = createHash("sha256").update(JSON.stringify([agentId, hash, capture.path])).digest("hex");
    this.entries.delete(id);
    this.entries.set(id, { agentId, cwd, path: capture.path, hash });
    if (this.entries.size > 512) this.entries.delete(this.entries.keys().next().value!);
    return { id, label: capture.label, aspectRatio: image.aspectRatio };
  }

  async read(agentId: string, id: string) {
    const source = this.entries.get(id);
    if (source?.agentId === agentId) {
      const image = await this.load(agentId, source.cwd, source.path);
      if (this.entries.get(id) === source && fingerprintImage(image).hash === source.hash) return { uri: image.uri };
    }
    throw Error("This capture changed or is no longer available.");
  }

  clear(agentId?: string) {
    for (const [id, source] of this.entries) {
      if (!agentId || source.agentId === agentId) this.entries.delete(id);
    }
  }
}
