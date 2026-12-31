// Replacement for `AnswerFoot`: keeps the built-in Copy, Quote, and timestamp, and appends generation speed (`t/s`)
// with a tooltip showing output tokens (and reasoning tokens when reported), decode time, and TTFT.

import { Tooltip } from "@earendil-works/elanor-react";
import type { SessionId } from "@earendil-works/pi-roam/v1";
import { useAction, useHeld, useMessages, useNarrowViewport } from "@earendil-works/pi-roam/v1/web";
import type { AnswerFootProps } from "@earendil-works/pi-roam/v1/web/transcript";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import styles from "./answer-foot.module.css";
import { formatDuration, formatRate, formatTokens, parseAnswerTimestamp, tokensPerSecond } from "./format.ts";
import { messages } from "./messages.ts";
import { type AnswerMetric, AnswerSpeed, type LookupQuery } from "./own.ts";
import { type LookupOutcome, metricKey, type SessionSpeedStore, type SpeedStores } from "./store.ts";

/** Hold reading no state members: we only call the `lookup` method. */
const NO_READ = [] as const;

/** No-op subscription when the session or timestamp is not yet known. */
const NO_SUBSCRIBE = (): (() => void) => () => {};

/** Ancestor session and optional subagent conversation discovered from the surrounding transcript host. */
type TranscriptHost = {
	readonly session: SessionId;
	readonly conversation: string | undefined;
};

/** Finds the enclosing session id (and subagent conversation key, if in a subagent pane) from `element`. */
function locateTranscriptHost(element: HTMLElement | null): TranscriptHost | undefined {
	if (element === null) return undefined;
	const sessionEl = element.closest<HTMLElement>("[data-coding-session], [data-transcript-session], [data-tour-chat]");
	if (sessionEl === null) return undefined;
	const session = (sessionEl.dataset.codingSession ??
		sessionEl.dataset.transcriptSession ??
		sessionEl.dataset.tourChat) as SessionId | undefined;
	if (session === undefined || session === "") return undefined;
	const subagentEl = element.closest<HTMLElement>("[data-subagents-pane]");
	const conversation = subagentEl?.dataset.subagentsPane || undefined;
	return { session, conversation };
}

/** Replacement `AnswerFoot` showing `t/s` next to the timestamp. */
export function AnswerFootWithSpeed({ stores, ...props }: AnswerFootProps & { readonly stores: SpeedStores }) {
	const { BuiltIn, answer, timeNode } = props;
	const locateRef = useRef<HTMLSpanElement>(null);
	const [host, setHost] = useState<TranscriptHost | undefined>(undefined);

	useLayoutEffect(() => {
		const found = locateTranscriptHost(locateRef.current);
		setHost((prev) => {
			if (prev?.session === found?.session && prev?.conversation === found?.conversation) return prev;
			return found;
		});
	}, []);

	const timestamp = parseAnswerTimestamp(answer.key);
	const store = host === undefined ? undefined : stores.of(host.session);
	const metric = useAnswerMetric(host, timestamp, store);

	return (
		<BuiltIn
			{...props}
			timeNode={
				<span className={styles.meta} ref={locateRef}>
					{timeNode}
					{metric === undefined ? null : <SpeedBadge hasTime={timeNode !== null} metric={metric} />}
				</span>
			}
		/>
	);
}

/** Holds `AnswerSpeed` for `host.session`, registers this component as a batch runner, and subscribes to `timestamp`. */
function useAnswerMetric(
	host: TranscriptHost | undefined,
	timestamp: number | undefined,
	store: SessionSpeedStore | undefined,
): AnswerMetric | undefined {
	const hold = useHeld(AnswerSpeed, host === undefined ? undefined : { session: host.session }, NO_READ);
	const reader = hold.kind === "ready" ? hold.held.can.read : undefined;
	const action = useAction(reader);

	useEffect(() => {
		if (store === undefined || reader === undefined) return;
		const run = async (query: LookupQuery): Promise<LookupOutcome> => {
			const outcome = await action.overlap((ctx) => reader.lookup(query, ctx));
			if (outcome.kind === "done") return { kind: "done", value: outcome.value };
			return { kind: "retry" };
		};
		return store.attachRunner(run);
	}, [store, reader, action.overlap]);

	useEffect(() => {
		if (store === undefined || timestamp === undefined) return;
		store.request(timestamp, host?.conversation);
	}, [store, timestamp, host?.conversation]);

	const key = timestamp === undefined ? undefined : metricKey(timestamp, host?.conversation);
	const subscribe = useCallback(
		(listener: () => void) => {
			if (store === undefined || key === undefined) return NO_SUBSCRIBE();
			return store.subscribe(key, listener);
		},
		[store, key],
	);
	const snapshot = useSyncExternalStore(subscribe, () =>
		store === undefined || key === undefined ? undefined : store.get(key),
	);
	return snapshot ?? undefined;
}

/** Renders `· <rate> t/s · <decode> decode · <ttft> TTFT` inline, with output token details on hover. */
function SpeedBadge({ metric, hasTime }: { readonly metric: AnswerMetric; readonly hasTime: boolean }) {
	const { t } = useMessages(messages);
	const narrow = useNarrowViewport();
	const tps = tokensPerSecond(metric);
	if (tps === undefined) return null;

	const rate = formatRate(tps);
	const output = formatTokens(metric.output);
	const hasReasoning = metric.reasoning !== undefined && metric.reasoning > 0;
	const reasoning = hasReasoning ? formatTokens(metric.reasoning!) : "";
	const hasSplit = metric.generationMs !== undefined && metric.ttftMs !== undefined;

	const decode = hasSplit ? formatDuration(metric.generationMs!) : undefined;
	const ttft = hasSplit ? formatDuration(metric.ttftMs!) : undefined;
	const total = formatDuration(metric.durationMs);

	let detail: string;
	if (decode !== undefined && ttft !== undefined) {
		detail = hasReasoning
			? t("decodeTooltipWithReasoning", output, reasoning, decode, ttft, rate)
			: t("decodeTooltip", output, decode, ttft, rate);
	} else {
		detail = hasReasoning
			? t("totalTooltipWithReasoning", output, reasoning, total, rate)
			: t("totalTooltip", output, total, rate);
	}

	const label = (
		<span
			className={styles.speed}
			data-decode-ms={metric.generationMs}
			data-tokens-per-second={rate}
			data-ttft-ms={metric.ttftMs}
		>
			<span>{t("tps", rate)}</span>
			{decode !== undefined && ttft !== undefined ? (
				<>
					<span aria-hidden="true" className={styles.dot}>
						·
					</span>
					<span>{t("decode", decode)}</span>
					<span aria-hidden="true" className={styles.dot}>
						·
					</span>
					<span>{t("ttft", ttft)}</span>
				</>
			) : (
				<>
					<span aria-hidden="true" className={styles.dot}>
						·
					</span>
					<span>{t("total", total)}</span>
				</>
			)}
		</span>
	);

	return (
		<>
			{hasTime ? (
				<span aria-hidden="true" className={styles.dot}>
					·
				</span>
			) : null}
			<Tooltip.Root disabled={narrow}>
				<Tooltip.Trigger render={label} />
				<Tooltip.Portal>
					<Tooltip.Positioner>
						<Tooltip.Popup>{detail}</Tooltip.Popup>
					</Tooltip.Positioner>
				</Tooltip.Portal>
			</Tooltip.Root>
		</>
	);
}
