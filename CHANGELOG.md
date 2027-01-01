# Changelog

## [0.4.0]

- Show only generation speed (`<rate> t/s`) inline in the message footer, keeping decode time, TTFT, and output token counts in the hover tooltip.

## [0.3.1]

- Label fallback total duration explicitly as `<duration> total` inline when decode/TTFT split is unavailable.

## [0.3.0]

- Show decode time and TTFT inline next to `t/s` in the message footer (`<rate> t/s · <decode> decode · <ttft> TTFT`), falling back to total duration for historical messages.

## [0.2.0]

- Measure time-to-first-token (TTFT) during streaming and compute true decode speed (`output / decodeTime`) excluding TTFT, with decode duration and TTFT shown in the hover tooltip.
- Fall back to total response duration (labeled `total incl. TTFT` in the tooltip) for historical messages recorded before this version.

## [0.1.0]

- Show generation speed (`t/s`) in the footer of every finished assistant message, with token and duration details on hover.
