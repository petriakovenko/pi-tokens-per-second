// Per-session client batcher and per-message external store for `AnswerSpeed.lookup`.
// Batches all `AnswerFoot` mounts from the same render frame into a single RPC per conversation, caches immutable
// metrics, and notifies only the specific message whose metric resolved so sibling answers never re-render.

import type { SessionId } from "@earendil-works/pi-roam/v1";
import { type AnswerMetric, LOOKUP_MAX, type LookupQuery } from "./own.ts";

/** Outcome of one `lookup` attempt through a mounted component's `useAction`. */
export type LookupOutcome =
	| { readonly kind: "done"; readonly value: Readonly<Record<string, AnswerMetric>> }
	| { readonly kind: "retry" }
	| { readonly kind: "failed" };

/** A mounted component's callback that runs `AnswerSpeed.lookup` under its `useAction`. */
export type LookupRunner = (query: LookupQuery) => Promise<LookupOutcome>;

/** How long to coalesce sibling `AnswerFoot` mounts into one batch RPC. */
const BATCH_DELAY_MS = 10;

/** Maximum retries if a batch is cancelled because its owning component unmounted mid-flight. */
const MAX_RETRIES = 3;

/** Builds the store key for one answer within a session. */
export function metricKey(timestamp: number, conversation: string | undefined): string {
	return `${conversation ?? ""}:${timestamp}`;
}

type PendingItem = {
	readonly key: string;
	readonly timestamp: number;
	readonly conversation: string | undefined;
};

/** Client cache and batcher for one session. */
export class SessionSpeedStore {
	readonly #metrics = new Map<string, AnswerMetric | null>();
	readonly #listeners = new Map<string, Set<() => void>>();
	readonly #queued = new Map<string, PendingItem>();
	readonly #inFlight = new Set<string>();
	readonly #retries = new Map<string, number>();
	readonly #runners = new Set<LookupRunner>();
	#timer: ReturnType<typeof setTimeout> | undefined;

	/** Returns the cached metric (`null` if known absent, `undefined` if not yet fetched). */
	get(key: string): AnswerMetric | null | undefined {
		return this.#metrics.get(key);
	}

	/** Subscribes `listener` to updates for `key` only. */
	subscribe(key: string, listener: () => void): () => void {
		let set = this.#listeners.get(key);
		if (set === undefined) {
			set = new Set();
			this.#listeners.set(key, set);
		}
		set.add(listener);
		return () => {
			set.delete(listener);
			if (set.size === 0) this.#listeners.delete(key);
		};
	}

	/** Registers a mounted component's lookup runner; kicks off queued lookups if any are waiting. */
	attachRunner(runner: LookupRunner): () => void {
		this.#runners.add(runner);
		if (this.#queued.size > 0) this.#scheduleFlush();
		return () => {
			this.#runners.delete(runner);
			if (this.#runners.size === 0 && this.#timer !== undefined) {
				clearTimeout(this.#timer);
				this.#timer = undefined;
			}
		};
	}

	/** Enqueues a lookup for `(timestamp, conversation)` if not already cached, queued, or in flight. */
	request(timestamp: number, conversation: string | undefined): void {
		const key = metricKey(timestamp, conversation);
		if (this.#metrics.has(key) || this.#inFlight.has(key) || this.#queued.has(key)) return;
		this.#queued.set(key, { key, timestamp, conversation });
		if (this.#runners.size > 0) this.#scheduleFlush();
	}

	#scheduleFlush(): void {
		if (this.#timer !== undefined) return;
		this.#timer = setTimeout(() => {
			this.#timer = undefined;
			this.#flush();
		}, BATCH_DELAY_MS);
	}

	#flush(): void {
		if (this.#queued.size === 0) return;
		const runner = this.#pickRunner();
		if (runner === undefined) return;

		// Group queued items by conversation so each batch carries at most one conversation hint.
		const groups = new Map<string | undefined, PendingItem[]>();
		for (const item of this.#queued.values()) {
			let list = groups.get(item.conversation);
			if (list === undefined) {
				list = [];
				groups.set(item.conversation, list);
			}
			list.push(item);
		}
		this.#queued.clear();

		for (const [conversation, items] of groups) {
			for (let offset = 0; offset < items.length; offset += LOOKUP_MAX) {
				const chunk = items.slice(offset, offset + LOOKUP_MAX);
				this.#dispatchChunk(runner, conversation, chunk);
			}
		}
	}

	#dispatchChunk(runner: LookupRunner, conversation: string | undefined, chunk: readonly PendingItem[]): void {
		const timestamps: number[] = [];
		for (const item of chunk) {
			this.#inFlight.add(item.key);
			timestamps.push(item.timestamp);
		}
		const query: LookupQuery = conversation === undefined ? { timestamps } : { timestamps, conversation };
		void runner(query).then((outcome) => {
			for (const item of chunk) this.#inFlight.delete(item.key);
			if (outcome.kind === "done") {
				for (const item of chunk) {
					this.#retries.delete(item.key);
					const found = outcome.value[String(item.timestamp)] ?? null;
					this.#metrics.set(item.key, found);
					this.#notify(item.key);
				}
				return;
			}
			if (outcome.kind === "retry") {
				let requeued = false;
				for (const item of chunk) {
					const attempts = (this.#retries.get(item.key) ?? 0) + 1;
					if (attempts <= MAX_RETRIES && !this.#metrics.has(item.key)) {
						this.#retries.set(item.key, attempts);
						this.#queued.set(item.key, item);
						requeued = true;
					}
				}
				if (requeued && this.#runners.size > 0) this.#scheduleFlush();
			}
		});
	}

	#pickRunner(): LookupRunner | undefined {
		for (const runner of this.#runners) return runner;
		return undefined;
	}

	#notify(key: string): void {
		const set = this.#listeners.get(key);
		if (set === undefined) return;
		for (const listener of set) listener();
	}
}

/** Page-lifetime registry of per-session speed stores (one per facet instance). */
export class SpeedStores {
	readonly #stores = new Map<SessionId, SessionSpeedStore>();

	of(session: SessionId): SessionSpeedStore {
		let store = this.#stores.get(session);
		if (store === undefined) {
			store = new SessionSpeedStore();
			this.#stores.set(session, store);
		}
		return store;
	}
}
