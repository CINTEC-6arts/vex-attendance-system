import { styleText } from "util";

export function log(message: string): void {
    const timestamp = Temporal.Now.zonedDateTimeISO().round({ smallestUnit: "second" }).toPlainDateTime().toString();
    console.log(styleTimestamp(`[${timestamp}]`), message);
}

export function styleURL(url: string | URL): string {
    return styleText("greenBright", url.toString());
}

export function styleTimestamp(timestamp: string): string {
    return styleText("cyanBright", timestamp);
}

export function styleHighlight(text: string): string {
    return styleText("yellowBright", text);
}

export function styleError(text: string): string {
    return styleText("redBright", text);
}

export function formatLocalTimestamp(instant: string | Date): string {
    const value = instant instanceof Date ? instant.toISOString() : instant;
    return Temporal.Instant.from(value)
        .toZonedDateTimeISO(Temporal.Now.timeZoneId())
        .round({ smallestUnit: "second" })
        .toPlainDateTime()
        .toString();
}
