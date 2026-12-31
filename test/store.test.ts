import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { LookupQuery } from "../own.ts";
import { type LookupOutcome, metricKey, SessionSpeedStore } from "../store.ts";

describe("SessionSpeedStore", () => {
	it("coalesces sibling requests into one batch and notifies only matching keys", async () => {
		const store = new SessionSpeedStore();
		const calls: LookupQuery[] = [];
		const detach = store.attachRunner(async (query): Promise<LookupOutcome> => {
			calls.push(query);
			return {
				kind: "done",
				value: {
					"1000": { output: 200, durationMs: 4000 },
				},
			};
		});

		let hits1 = 0;
		let hits2 = 0;
		const unsub1 = store.subscribe(metricKey(1000, undefined), () => {
			hits1++;
		});
		const unsub2 = store.subscribe(metricKey(2000, undefined), () => {
			hits2++;
		});

		store.request(1000, undefined);
		store.request(2000, undefined);

		await new Promise((resolve) => setTimeout(resolve, 40));

		assert.equal(calls.length, 1);
		assert.deepEqual(calls[0], { timestamps: [1000, 2000] });
		assert.deepEqual(store.get(metricKey(1000, undefined)), { output: 200, durationMs: 4000 });
		assert.equal(store.get(metricKey(2000, undefined)), null);
		assert.equal(hits1, 1);
		assert.equal(hits2, 1);

		// Subsequent request for an already-cached or known-absent timestamp makes no new RPC.
		store.request(1000, undefined);
		store.request(2000, undefined);
		await new Promise((resolve) => setTimeout(resolve, 40));
		assert.equal(calls.length, 1);

		unsub1();
		unsub2();
		detach();
	});

	it("retries cancelled batches using another mounted runner", async () => {
		const store = new SessionSpeedStore();
		let attempt = 0;
		const detach1 = store.attachRunner(async (): Promise<LookupOutcome> => {
			attempt++;
			detach1();
			return { kind: "retry" };
		});
		const detach2 = store.attachRunner(async (): Promise<LookupOutcome> => {
			attempt++;
			return {
				kind: "done",
				value: {
					"3000": { output: 50, durationMs: 1000, reasoning: 10 },
				},
			};
		});

		store.request(3000, "2");
		await new Promise((resolve) => setTimeout(resolve, 60));

		assert.equal(attempt, 2);
		assert.deepEqual(store.get(metricKey(3000, "2")), { output: 50, durationMs: 1000, reasoning: 10 });
		detach2();
	});
});
