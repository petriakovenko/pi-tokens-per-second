// Pure formatting, parsing, and timing helpers for message throughput (tokens per second).

import type { AnswerMetric } from "./own.ts";

/** Prefix `pi.transcript` uses for committed assistant answer keys (`a:<timestamp>`). */
const ANSWER_KEY_PREFIX = "a:";

/** Split of a response's total duration into TTFT and decode duration. */
export type TimingSplit = {
	readonly ttftMs: number;
	readonly generationMs: number;
};

/** Parses the request timestamp (ms) from a transcript `answer.key`, or `undefined` if unrecognized. */
export function parseAnswerTimestamp(key: string): number | undefined {
	if (!key.startsWith(ANSWER_KEY_PREFIX)) return undefined;
	const raw = key.slice(ANSWER_KEY_PREFIX.length);
	if (raw.length === 0 || !/^\d+$/.test(raw)) return undefined;
	const value = Number(raw);
	return Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

/**
 * Computes decode duration and TTFT from the monotonic clock readings of a streamed response.
 * `firstPartialAt` is observed when Durable flushes the first non-empty partial (~`partialIntervalMs` after the first
 * content token arrived), so subtracting `partialIntervalMs` recovers the first-token instant.
 */
export function computeTimingSplit(
	startedAt: number,
	firstPartialAt: number,
	endedAt: number,
	durationMs: number,
	partialIntervalMs: number,
): TimingSplit | undefined {
	if (!Number.isFinite(durationMs) || durationMs <= 0) return undefined;
	const firstTokenAt = Math.max(startedAt, firstPartialAt - Math.max(0, partialIntervalMs));
	const rawGen = endedAt - firstTokenAt;
	if (!Number.isFinite(rawGen) || rawGen <= 0) return undefined;
	const total = Math.max(1, Math.round(durationMs));
	const generationMs = Math.min(total, Math.max(1, Math.round(rawGen)));
	const ttftMs = Math.max(0, total - generationMs);
	return { ttftMs, generationMs };
}

/**
 * Computes tokens per second from a message's output tokens and decode duration (when observed) or total duration
 * (fallback for historical/ultra-short messages), or `undefined` when unavailable.
 */
export function tokensPerSecond(metric: AnswerMetric): number | undefined {
	const elapsedMs = metric.generationMs ?? metric.durationMs;
	if (!Number.isFinite(metric.output) || !Number.isFinite(elapsedMs)) return undefined;
	if (metric.output <= 0 || elapsedMs <= 0) return undefined;
	return (metric.output * 1000) / elapsedMs;
}

/** Formats a tokens-per-second rate concisely (`142`, `64.2`, `0.85`). */
export function formatRate(tps: number): string {
	if (tps >= 100) return String(Math.round(tps));
	if (tps >= 1) return tps.toFixed(1);
	return tps.toFixed(2);
}

/** Formats an elapsed duration in milliseconds (`420ms`, `5.2s`, `1m 14s`). */
export function formatDuration(durationMs: number): string {
	if (durationMs < 1000) return `${Math.round(durationMs)}ms`;
	const totalSeconds = durationMs / 1000;
	if (totalSeconds < 60) return `${totalSeconds.toFixed(1)}s`;
	const minutes = Math.floor(totalSeconds / 60);
	const seconds = Math.round(totalSeconds % 60);
	if (seconds === 60) return `${minutes + 1}m 0s`;
	return `${minutes}m ${seconds}s`;
}

/** Formats an integer token count with thousands separators. */
export function formatTokens(count: number): string {
	return count.toLocaleString("en-US");
}
