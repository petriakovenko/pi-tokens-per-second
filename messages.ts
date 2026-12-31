// The plugin's texts people read: inline speed/timing labels and their hover tooltip.

import { tokensPerSecondPlugin } from "./plugin.ts";

export const messages = tokensPerSecondPlugin.messages({
	en: {
		tps: (rate: string) => `${rate} t/s`,
		decode: (duration: string) => `${duration} decode`,
		ttft: (duration: string) => `${duration} TTFT`,
		total: (duration: string) => `${duration} total`,
		decodeTooltip: (output: string, decode: string, ttft: string, rate: string) =>
			`${output} output tokens · ${decode} decode · ${ttft} TTFT (${rate} t/s)`,
		decodeTooltipWithReasoning: (output: string, reasoning: string, decode: string, ttft: string, rate: string) =>
			`${output} output tokens (${reasoning} reasoning) · ${decode} decode · ${ttft} TTFT (${rate} t/s)`,
		totalTooltip: (output: string, duration: string, rate: string) =>
			`${output} output tokens · ${duration} total incl. TTFT (${rate} t/s)`,
		totalTooltipWithReasoning: (output: string, reasoning: string, duration: string, rate: string) =>
			`${output} output tokens (${reasoning} reasoning) · ${duration} total incl. TTFT (${rate} t/s)`,
	},
	de: {
		tps: (rate: string) => `${rate} t/s`,
		decode: (duration: string) => `${duration} Generierung`,
		ttft: (duration: string) => `${duration} TTFT`,
		total: (duration: string) => `${duration} gesamt`,
		decodeTooltip: (output: string, decode: string, ttft: string, rate: string) =>
			`${output} Ausgabe-Tokens · ${decode} Generierung · ${ttft} TTFT (${rate} t/s)`,
		decodeTooltipWithReasoning: (output: string, reasoning: string, decode: string, ttft: string, rate: string) =>
			`${output} Ausgabe-Tokens (${reasoning} Reasoning) · ${decode} Generierung · ${ttft} TTFT (${rate} t/s)`,
		totalTooltip: (output: string, duration: string, rate: string) =>
			`${output} Ausgabe-Tokens · ${duration} gesamt inkl. TTFT (${rate} t/s)`,
		totalTooltipWithReasoning: (output: string, reasoning: string, duration: string, rate: string) =>
			`${output} Ausgabe-Tokens (${reasoning} Reasoning) · ${duration} gesamt inkl. TTFT (${rate} t/s)`,
	},
});
