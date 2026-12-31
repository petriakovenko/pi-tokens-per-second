// The plugin's internal worker contract shared between its worker and web facets: looks up output token count,
// response duration, and (when observed while streaming) TTFT and decode duration for finished assistant messages.

import { arr, int, map, method, obj, opt, Session, SessionId, type Static, str } from "@earendil-works/pi-roam/v1";
import { tokensPerSecondPlugin } from "./plugin.ts";

/** Maximum number of message timestamps queried in a single batch call. */
export const LOOKUP_MAX = 200;

/** Output token count and timing metrics of one finished assistant message. */
export const AnswerMetric = obj({
	output: int({ min: 0 }),
	/** Total request-to-end duration recorded by pi-ai (includes TTFT). */
	durationMs: int({ min: 0 }),
	reasoning: opt(int({ min: 0 })),
	/** Time from request start to first streamed token (ms), when observed live. */
	ttftMs: opt(int({ min: 0 })),
	/** Decode duration from first streamed token to response end (ms), when observed live. */
	generationMs: opt(int({ min: 1 })),
});
export type AnswerMetric = Static<typeof AnswerMetric>;

/** Batch query of assistant message timestamps, optionally scoped to one conversation key. */
export const LookupQuery = obj({
	timestamps: arr(int({ min: 0 }), { max: LOOKUP_MAX }),
	conversation: opt(str({ max: 64 })),
});
export type LookupQuery = Static<typeof LookupQuery>;

/**
 * Worker-side read of per-message generation metrics for a session (`local.tokens-per-second.answer-speed`).
 * Admitted to anyone with `read` access to the session.
 */
export const AnswerSpeed = tokensPerSecondPlugin.remote("answer-speed", {
	version: 1,
	params: { session: SessionId },
	hostAddress: ({ session }) => Session({ session }),
	admission: obj({}),
	state: {},
	methods: {
		lookup: method(LookupQuery, map(AnswerMetric)),
	},
	ticks: {
		read: { gives: ["lookup"] },
	},
});
