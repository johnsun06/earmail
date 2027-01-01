import { getSetting, setSetting } from "./storage";

export type ScheduledBatch = {
  id: string;
  draftIds: string[];
  whenIso: string;
  timeZone: string;
  label: string;
  createdAt: string;
};

const KEY = "scheduledBatches";

export function listBatches(): ScheduledBatch[] {
  return getSetting<ScheduledBatch[]>(KEY, []);
}

export function saveBatches(batches: ScheduledBatch[]): void {
  setSetting(KEY, batches);
}

export function upsertBatch(batch: ScheduledBatch): void {
  const all = listBatches().filter((b) => b.id !== batch.id);
  all.push(batch);
  saveBatches(all);
}

export function removeBatch(id: string): void {
  saveBatches(listBatches().filter((b) => b.id !== id));
}

export function dueBatches(now = Date.now()): ScheduledBatch[] {
  return listBatches().filter((b) => new Date(b.whenIso).getTime() <= now);
}
