import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import {
	computeTimingSplit,
	formatDuration,
	formatRate,
	formatTokens,
	parseAnswerTimestamp,
	tokensPerSecond,
} from "../format.ts";
import { TimingStore } from "../timing.ts";

describe("format helpers", () => {
	it("parses committed answer keys", () => {
		assert.equal(parseAnswerTimestamp("a:1700000000000"), 1700000000000);
		assert.equal(parseAnswerTimestamp("a:0"), 0);
		assert.equal(parseAnswerTimestamp("u:1700000000000"), undefined);
		assert.equal(parseAnswerTimestamp("a:"), undefined);
		assert.equal(parseAnswerTimestamp("a:abc"), undefined);
		assert.equal(parseAnswerTimestamp("a:-5"), undefined);
		assert.equal(parseAnswerTimestamp("a:12.3"), undefined);
	});

	it("computes decode timing split excluding TTFT", () => {
		// Started at 1000ms, first token arrived at 5000ms -> partial flushed at 5100ms, ended at 6000ms (total 5000ms)
		const split = computeTimingSplit(1000, 5100, 6000, 5000, 100);
		assert.deepEqual(split, { ttftMs: 4000, generationMs: 1000 });

		// Clamps generationMs to at most total durationMs even if clock jitter makes endedAt - firstTokenAt slightly larger
		const jitter = computeTimingSplit(1000, 1050, 2200, 1000, 100);
		assert.deepEqual(jitter, { ttftMs: 0, generationMs: 1000 });

		assert.equal(computeTimingSplit(1000, 2000, 3000, 0, 100), undefined);
	});

	it("prefers decode duration over total duration when computing t/s", () => {
		assert.equal(tokensPerSecond({ output: 100, durationMs: 5000 }), 20);
		assert.equal(tokensPerSecond({ output: 100, durationMs: 5000, ttftMs: 4000, generationMs: 1000 }), 100);
		assert.equal(tokensPerSecond({ output: 0, durationMs: 2000 }), undefined);
		assert.equal(tokensPerSecond({ output: 100, durationMs: 0 }), undefined);
	});

	it("formats rates concisely across magnitudes", () => {
		assert.equal(formatRate(142.4), "142");
		assert.equal(formatRate(100), "100");
		assert.equal(formatRate(64.24), "64.2");
		assert.equal(formatRate(1.05), "1.1");
		assert.equal(formatRate(0.846), "0.85");
	});

	it("formats durations cleanly", () => {
		assert.equal(formatDuration(420), "420ms");
		assert.equal(formatDuration(5240), "5.2s");
		assert.equal(formatDuration(74_000), "1m 14s");
		assert.equal(formatDuration(119_600), "2m 0s");
	});

	it("formats token counts with separators", () => {
		assert.equal(formatTokens(42), "42");
		assert.equal(formatTokens(12345), "12,345");
	});
});

describe("TimingStore", () => {
	it("persists and reloads timing splits from disk", async () => {
		const dir = await mkdtemp(join(tmpdir(), "tps-timing-"));
		try {
			const writer = new TimingStore(dir);
			await writer.load();
			await writer.record(1700000000001, { ttftMs: 3200, generationMs: 1800 });
			assert.deepEqual(writer.get(1700000000001), { ttftMs: 3200, generationMs: 1800 });

			const reader = new TimingStore(dir);
			await reader.load();
			assert.deepEqual(reader.get(1700000000001), { ttftMs: 3200, generationMs: 1800 });
			assert.equal(reader.get(9999999999999), undefined);
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	});
});
