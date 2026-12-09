/**
 * Bounded store for immutable agent-facing observations, fork-owned because a compaction
 * prunes it: the fork keeps the newest observation per window and reports the rest as dropped.
 * `src/runtime.ts` re-exports this module so upstream `src/` keeps scheduling only.
 */
import { randomUUID } from "node:crypto";

export interface StoredState<T> {
	stateId: string;
	resourceKey: string;
	epoch: number;
	value: T;
}

/** Bounded insertion-ordered store for immutable agent-facing observations. */
export class StateStore<T> {
	private readonly records = new Map<string, StoredState<T>>();
	private readonly droppedAtCompaction = new Set<string>();

	constructor(private readonly limit = 128) {}

	create(resourceKey: string, epoch: number, value: T): StoredState<T> {
		const record = { stateId: randomUUID(), resourceKey, epoch, value };
		this.set(record);
		return record;
	}

	set(record: StoredState<T>): void {
		this.droppedAtCompaction.delete(record.stateId);
		this.records.delete(record.stateId);
		this.records.set(record.stateId, record);
		while (this.records.size > this.limit) {
			const oldest = this.records.keys().next().value as string | undefined;
			if (!oldest) break;
			this.records.delete(oldest);
		}
	}

	get(stateId: string): StoredState<T> | undefined {
		return this.records.get(stateId);
	}

	/**
	 * Drops every record except the newest one per resource key, so a compaction keeps the
	 * observation each window most recently showed and reports the rest as dropped.
	 */
	retainNewestPerResource(): string[] {
		const newest = new Map<string, string>();
		for (const record of this.records.values()) newest.set(record.resourceKey, record.stateId);
		const dropped: string[] = [];
		for (const [stateId, record] of this.records) {
			if (newest.get(record.resourceKey) === stateId) continue;
			this.records.delete(stateId);
			this.droppedAtCompaction.add(stateId);
			dropped.push(stateId);
		}
		while (this.droppedAtCompaction.size > this.limit) {
			const oldest = this.droppedAtCompaction.values().next().value as string | undefined;
			if (oldest === undefined) break;
			this.droppedAtCompaction.delete(oldest);
		}
		return dropped;
	}

	/** True when a compaction, rather than LRU eviction, dropped this id. */
	wasDroppedAtCompaction(stateId: string): boolean {
		return this.droppedAtCompaction.has(stateId);
	}

	clear(): void {
		this.records.clear();
		this.droppedAtCompaction.clear();
	}

	get size(): number {
		return this.records.size;
	}
}
