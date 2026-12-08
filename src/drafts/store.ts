import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";

export type DraftStatus = "pending" | "submitted" | "partially_submitted" | "failed" | "discarded";

export interface PriceChange {
  skuId: string;
  amount: string;
  currency: string;
}

export interface InventoryChange {
  skuId: string;
  warehouseId: string;
  quantity: number;
}

export interface DraftChanges {
  title?: string;
  description?: string;
  /** Image URLs to upload, or uris of images already on TikTok Shop. In display order. */
  images?: string[];
  prices?: PriceChange[];
  inventory?: InventoryChange[];
}

/** What the changed fields held when the draft was made, to show a diff and catch conflicts. */
export interface DraftOriginal {
  title?: string;
  description?: string;
  images?: string[];
  prices?: PriceChange[];
  inventory?: InventoryChange[];
}

export type SubmitStep = "details" | "prices" | "inventory";

export interface StepResult {
  step: SubmitStep;
  ok: boolean;
  error?: string;
  at: string;
}

export interface Draft {
  id: string;
  productId: string;
  productTitle: string;
  status: DraftStatus;
  changes: DraftChanges;
  original: DraftOriginal;
  createdAt: string;
  updatedAt: string;
  submittedAt?: string;
  results?: StepResult[];
}

interface DraftFile {
  version: 1;
  drafts: Draft[];
}

/** Keeps drafts in drafts.json in the data directory. One process at a time. */
export class DraftStore {
  private readonly file: string;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly dataDir: string,
    private readonly now: () => Date = () => new Date(),
  ) {
    this.file = join(dataDir, "drafts.json");
  }

  async list(status?: DraftStatus): Promise<Draft[]> {
    const { drafts } = await this.read();
    return status ? drafts.filter((draft) => draft.status === status) : drafts;
  }

  async get(id: string): Promise<Draft | undefined> {
    const { drafts } = await this.read();
    return drafts.find((draft) => draft.id === id);
  }

  async findPendingForProduct(productId: string): Promise<Draft | undefined> {
    const { drafts } = await this.read();
    return drafts.find((draft) => draft.productId === productId && draft.status === "pending");
  }

  create(input: Pick<Draft, "productId" | "productTitle" | "changes" | "original">): Promise<Draft> {
    return this.mutate((file) => {
      const timestamp = this.now().toISOString();
      const draft: Draft = {
        id: randomUUID(),
        status: "pending",
        createdAt: timestamp,
        updatedAt: timestamp,
        ...input,
      };
      file.drafts.push(draft);
      return draft;
    });
  }

  update(id: string, change: (draft: Draft) => void): Promise<Draft> {
    return this.mutate((file) => {
      const draft = file.drafts.find((candidate) => candidate.id === id);
      if (!draft) throw new Error(`No draft with id ${id}`);
      change(draft);
      draft.updatedAt = this.now().toISOString();
      return draft;
    });
  }

  private async read(): Promise<DraftFile> {
    try {
      return JSON.parse(await readFile(this.file, "utf8")) as DraftFile;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return { version: 1, drafts: [] };
      throw error;
    }
  }

  /** Runs read-change-write steps one after another so concurrent calls do not lose writes. */
  private mutate<T>(change: (file: DraftFile) => T): Promise<T> {
    const run = this.queue.then(async () => {
      const file = await this.read();
      const result = change(file);
      await mkdir(this.dataDir, { recursive: true, mode: 0o700 });
      const temp = `${this.file}.tmp`;
      await writeFile(temp, JSON.stringify(file, null, 2), { mode: 0o600 });
      await rename(temp, this.file);
      return result;
    });
    this.queue = run.catch(() => undefined);
    return run;
  }
}
