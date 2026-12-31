// Live TTFT & decode-duration tracking on a session's worker.
// Hooks `GenerationTask` (`beforeRequest`, `beforeProviderRequest`, `afterResponse`) via `HarnessPlugins` and attaches
// a short-lived `LiveDoc` observer only while a provider request is waiting for its first streamed token, detaching as
// soon as the first partial arrives (or the request ends/aborts) so idle stop is never delayed.

import { appendFile, readFile } from "node:fs/promises";
import { join } from "node:path";
import {
	BACKGROUND_CONTEXT,
	type Context,
	contribute,
	type FacetHost,
	type PiRoamPrincipal,
	reportError,
	untilAborted,
} from "@earendil-works/pi-roam/v1";
import {
	type ConversationId,
	defineExtension,
	GenerationTask,
	hook,
	LiveDoc,
	type LiveState,
	type WatchCall,
	WorkerRuntime,
} from "@earendil-works/pi-roam/v1/worker";
import { HarnessPlugins, HarnessSettings, SessionHarness } from "@earendil-works/pi-roam/v1/worker/harness";
import { computeTimingSplit, type TimingSplit } from "./format.ts";
import { tokensPerSecondPlugin } from "./plugin.ts";

/** Durable's default `progress.partialIntervalMs` (100 ms). */
const DEFAULT_PARTIAL_INTERVAL_MS = 100;

/** Filename inside the session worker's private directory where measured splits are persisted. */
const TIMING_FILE = "local.tokens-per-second.jsonl";

/** Append-only persisted store of per-message `{ ttftMs, generationMs }` splits for one session worker. */
export class TimingStore {
	readonly #path: string;
	readonly #samples = new Map<number, TimingSplit>();
	#loaded: Promise<void> | undefined;

	constructor(dir: string) {
		this.#path = join(dir, TIMING_FILE);
	}

	/** Loads persisted samples from disk once (safe to call concurrently). */
	load(): Promise<void> {
		this.#loaded ??= this.#readDisk();
		return this.#loaded;
	}

	/** Returns the recorded timing split for `timestamp`, if known. */
	get(timestamp: number): TimingSplit | undefined {
		return this.#samples.get(timestamp);
	}

	/** Records a newly measured split in memory immediately and appends it to disk. */
	async record(timestamp: number, split: TimingSplit): Promise<void> {
		this.#samples.set(timestamp, split);
		try {
			const line = `${JSON.stringify({ ts: timestamp, ttftMs: split.ttftMs, generationMs: split.generationMs })}\n`;
			await appendFile(this.#path, line, "utf8");
		} catch (error) {
			reportError("local.tokens-per-second: failed to persist timing sample", error, BACKGROUND_CONTEXT);
		}
	}

	async #readDisk(): Promise<void> {
		let raw: string;
		try {
			raw = await readFile(this.#path, "utf8");
		} catch (error) {
			if ((error as NodeJS.ErrnoException | undefined)?.code === "ENOENT") return;
			reportError("local.tokens-per-second: failed to read timing samples", error, BACKGROUND_CONTEXT);
			return;
		}
		for (const line of raw.split("\n")) {
			if (line.length === 0) continue;
			try {
				const parsed = JSON.parse(line) as { ts?: unknown; ttftMs?: unknown; generationMs?: unknown };
				if (
					typeof parsed.ts === "number" &&
					typeof parsed.ttftMs === "number" &&
					typeof parsed.generationMs === "number" &&
					Number.isFinite(parsed.ts) &&
					Number.isFinite(parsed.ttftMs) &&
					Number.isFinite(parsed.generationMs) &&
					parsed.ttftMs >= 0 &&
					parsed.generationMs >= 1
				) {
					this.#samples.set(parsed.ts, {
						ttftMs: Math.round(parsed.ttftMs),
						generationMs: Math.round(parsed.generationMs),
					});
				}
			} catch {
				// Ignore any partial/corrupt trailing line from an abrupt worker exit.
			}
		}
	}
}

type ActiveRequest = {
	startedAt: number;
	firstPartialAt: number | undefined;
	detached: boolean;
	detach: (() => void) | undefined;
	removeAbort: (() => void) | undefined;
};

/** Cleans up any LiveDoc observer and abort listener held by `active`. */
function cleanupActive(active: ActiveRequest): void {
	active.detached = true;
	const detach = active.detach;
	active.detach = undefined;
	if (detach !== undefined) detach();
	const removeAbort = active.removeAbort;
	active.removeAbort = undefined;
	if (removeAbort !== undefined) removeAbort();
}

/** Registers the `HarnessPlugins` extension that measures TTFT and decode time for every model response. */
export function serveTiming(host: FacetHost<PiRoamPrincipal>, storeOf: (dir: string) => TimingStore): void {
	contribute(host, tokensPerSecondPlugin.id("timing"), (self) => {
		const runtime = self.registry(WorkerRuntime);
		const store = storeOf(runtime.value.dir);
		const harnesses = self.registry(SessionHarness);
		const settings = self.registry(HarnessSettings);
		const inFlight = new Map<ConversationId, ActiveRequest>();

		const attachLiveObserver = async (
			conversationId: ConversationId,
			active: ActiveRequest,
			ctx: Context,
		): Promise<void> => {
			const open = harnesses.value;
			if (open === undefined || active.detached) return;

			const onAbort = () => cleanupActive(active);
			if (ctx.abortSignal !== undefined) {
				if (ctx.abortSignal.aborted) {
					cleanupActive(active);
					return;
				}
				ctx.abortSignal.addEventListener("abort", onAbort, { once: true });
				active.removeAbort = () => ctx.abortSignal?.removeEventListener("abort", onAbort);
			}

			const advance = (call: WatchCall<Readonly<LiveState>>): void => {
				if (call.kind !== "value" || active.detached || active.firstPartialAt !== undefined) return;
				const content = call.value.generation?.message?.content;
				if (content !== undefined && content.length > 0) {
					active.firstPartialAt = performance.now();
					queueMicrotask(() => cleanupActive(active));
				}
			};

			try {
				const observation = await open.durable.observeDoc(LiveDoc, conversationId, { advance, end: () => {} }, ctx);
				if (observation === undefined) return;
				if (active.detached) {
					observation.detach();
					return;
				}
				const initialContent = observation.value.generation?.message?.content;
				if (initialContent !== undefined && initialContent.length > 0) {
					active.firstPartialAt = performance.now();
					observation.detach();
					cleanupActive(active);
					return;
				}
				active.detach = () => observation.detach();
			} catch {
				// Request cancelled or harness closed while attaching: clean up silently.
				cleanupActive(active);
			}
		};

		const extension = defineExtension({
			name: tokensPerSecondPlugin.id("timing"),
			hooks: [
				hook(GenerationTask, {
					beforeRequest: async (_request, api, ctx) => {
						const prev = inFlight.get(api.conversationId);
						if (prev !== undefined) cleanupActive(prev);
						const active: ActiveRequest = {
							startedAt: performance.now(),
							firstPartialAt: undefined,
							detached: false,
							detach: undefined,
							removeAbort: undefined,
						};
						inFlight.set(api.conversationId, active);
						await attachLiveObserver(api.conversationId, active, ctx);
						return undefined;
					},
					beforeProviderRequest: async (_request, api, ctx) => {
						const active = inFlight.get(api.conversationId);
						if (active === undefined) return undefined;
						active.startedAt = performance.now();
						if (active.firstPartialAt !== undefined) {
							// SDK-level retry after a partial from a failed stream: reset and watch again.
							cleanupActive(active);
							active.firstPartialAt = undefined;
							active.detached = false;
							await attachLiveObserver(api.conversationId, active, ctx);
						}
						return undefined;
					},
					afterResponse: async (message, api) => {
						const endedAt = performance.now();
						const active = inFlight.get(api.conversationId);
						if (active !== undefined) {
							inFlight.delete(api.conversationId);
							cleanupActive(active);
						}
						if (
							active?.firstPartialAt === undefined ||
							message.durationMs === undefined ||
							message.durationMs <= 0
						) {
							return;
						}
						const partialIntervalMs = settings.value?.progress?.partialIntervalMs ?? DEFAULT_PARTIAL_INTERVAL_MS;
						const split = computeTimingSplit(
							active.startedAt,
							active.firstPartialAt,
							endedAt,
							message.durationMs,
							partialIntervalMs,
						);
						if (split !== undefined) await store.record(message.timestamp, split);
					},
				}),
			],
		});

		self.contribute(HarnessPlugins, [extension]);

		self.onLive(async (ctx) => {
			try {
				await untilAborted(ctx);
			} finally {
				for (const active of inFlight.values()) cleanupActive(active);
				inFlight.clear();
			}
		});
	});
}
