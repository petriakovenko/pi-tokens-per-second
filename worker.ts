// Worker facet: serves `AnswerSpeed` on each session's worker (combining Durable's recorded usage/duration with live
// TTFT/decode measurements persisted in `TimingStore`) without keeping idle observers open.

import { type Context, defineFacet, until } from "@earendil-works/pi-roam/v1";
import { conversationKey } from "@earendil-works/pi-roam/v1/harness";
import {
	admitBySessionAccess,
	type ConversationId,
	type Cursor,
	type EntryId,
	type EntryRecord,
	WorkerRuntime,
} from "@earendil-works/pi-roam/v1/worker";
import { type OpenHarness, SessionHarness } from "@earendil-works/pi-roam/v1/worker/harness";
import { type AnswerMetric, AnswerSpeed } from "./own.ts";
import { serveTiming, TimingStore } from "./timing.ts";

/** Page size when scanning conversations or entries from Durable. */
const SCAN_PAGE = 200;

/** Base metrics extracted from Durable's stored `AssistantMessage`. */
type StoredMetric = {
	readonly output: number;
	readonly durationMs: number;
	readonly reasoning?: number;
};

/** Incremental index for one conversation inside a session's open harness. */
type ConversationCache = {
	lastEntryId: EntryId | undefined;
	readonly metrics: Map<number, StoredMetric>;
};

/** In-memory metrics index for one `OpenHarness` instance (discarded automatically if the harness reloads). */
type HarnessCache = {
	readonly byConversation: Map<string, ConversationCache>;
	readonly any: Map<number, StoredMetric>;
};

export default defineFacet((host) => {
	const stores = new Map<string, TimingStore>();
	const storeOf = (dir: string): TimingStore => {
		let store = stores.get(dir);
		if (store === undefined) {
			store = new TimingStore(dir);
			stores.set(dir, store);
		}
		return store;
	};
	serveTiming(host, storeOf);

	const caches = new WeakMap<OpenHarness, HarnessCache>();

	const cacheOf = (open: OpenHarness): HarnessCache => {
		let cache = caches.get(open);
		if (cache === undefined) {
			cache = { byConversation: new Map(), any: new Map() };
			caches.set(open, cache);
		}
		return cache;
	};

	host.serve(
		AnswerSpeed,
		(_params, _principal, _admitted, objectSelf) => {
			const runtime = objectSelf.registry(WorkerRuntime);
			const timingStore = storeOf(runtime.value.dir);
			const harness = objectSelf.registry(SessionHarness);
			const opened = async (ctx: Context): Promise<OpenHarness> =>
				(await until(harness, (found) => found !== undefined, ctx))!;

			return {
				lookup: async ({ timestamps, conversation }, ctx) => {
					if (timestamps.length === 0) return {};
					const [open] = await Promise.all([opened(ctx), timingStore.load()]);
					const cache = cacheOf(open);
					const missing = hasMissing(cache, timestamps, conversation);
					if (missing) await refreshCache(open, cache, ctx);
					return pickMetrics(cache, timingStore, timestamps, conversation);
				},
			};
		},
		{ admit: admitBySessionAccess(AnswerSpeed) },
	);
});

/** Whether any requested timestamp is not yet in `cache`. */
function hasMissing(cache: HarnessCache, timestamps: readonly number[], conversation: string | undefined): boolean {
	const scoped = conversation === undefined ? undefined : cache.byConversation.get(conversation)?.metrics;
	for (const ts of timestamps) {
		if (scoped !== undefined) {
			if (!scoped.has(ts) && !cache.any.has(ts)) return true;
		} else if (!cache.any.has(ts)) {
			return true;
		}
	}
	return false;
}

/** Collects found metrics for `timestamps`, preferring `conversation` when given and enriching with decode timing. */
function pickMetrics(
	cache: HarnessCache,
	timingStore: TimingStore,
	timestamps: readonly number[],
	conversation: string | undefined,
): Record<string, AnswerMetric> {
	const scoped = conversation === undefined ? undefined : cache.byConversation.get(conversation)?.metrics;
	const result: Record<string, AnswerMetric> = {};
	for (const ts of timestamps) {
		const base = scoped?.get(ts) ?? cache.any.get(ts);
		if (base === undefined) continue;
		const timing = timingStore.get(ts);
		result[String(ts)] =
			timing === undefined
				? base
				: {
						...base,
						ttftMs: timing.ttftMs,
						generationMs: timing.generationMs,
					};
	}
	return result;
}

/** Incrementally scans all conversations in `open.durable` for entries newer than each conversation's cached cursor. */
async function refreshCache(open: OpenHarness, cache: HarnessCache, ctx: Context): Promise<void> {
	// Read-only commit: writes nothing and never touches storage beyond reads.
	await open.durable.commit(async (tx) => {
		const conversations: ConversationId[] = [];
		let convCursor: Cursor | undefined;
		for (;;) {
			const page = await tx.scanConversations({}, SCAN_PAGE, convCursor);
			for (const record of page.items) conversations.push(record.id);
			if (page.next === undefined) break;
			convCursor = page.next;
		}

		for (const id of conversations) {
			const key = conversationKey(id);
			let conv = cache.byConversation.get(key);
			if (conv === undefined) {
				conv = { lastEntryId: undefined, metrics: new Map() };
				cache.byConversation.set(key, conv);
			}
			const minEntryId = conv.lastEntryId === undefined ? undefined : ((conv.lastEntryId + 1) as EntryId);
			let entryCursor: Cursor | undefined;
			for (;;) {
				const page = await tx.scanEntries(
					{
						conversationId: id,
						...(minEntryId === undefined ? {} : { minEntryId }),
						order: "ascending",
					},
					SCAN_PAGE,
					entryCursor,
				);
				for (const entry of page.items) {
					recordEntry(entry, conv, cache);
					conv.lastEntryId = entry.id;
				}
				if (page.next === undefined) break;
				entryCursor = page.next;
			}
		}
	}, ctx);
}

/** Extracts output token count and duration from any assistant messages on `entry`. */
function recordEntry(entry: EntryRecord, conv: ConversationCache, cache: HarnessCache): void {
	const messages = entry.model;
	if (messages === undefined) return;
	for (const message of messages) {
		if (message.role !== "assistant") continue;
		const durationMs = message.durationMs;
		const output = message.usage.output;
		if (typeof durationMs !== "number" || !Number.isFinite(durationMs) || durationMs <= 0) continue;
		if (typeof output !== "number" || !Number.isFinite(output) || output <= 0) continue;
		const reasoning = message.usage.reasoning;
		const metric: StoredMetric = {
			output: Math.round(output),
			durationMs: Math.round(durationMs),
			...(typeof reasoning === "number" && Number.isFinite(reasoning) && reasoning >= 0
				? { reasoning: Math.round(reasoning) }
				: {}),
		};
		conv.metrics.set(message.timestamp, metric);
		cache.any.set(message.timestamp, metric);
	}
}
