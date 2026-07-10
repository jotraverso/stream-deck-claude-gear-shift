import streamDeck from "@elgato/streamdeck";
import { EventEmitter } from "node:events";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { findClaudeInstalls } from "./paths";

/** One rate-limit window parsed from the `/usage` CLI output. */
export interface CliWindow {
	usedPercentage: number;
	/** Unix epoch ms when the window resets, if the reset time parsed cleanly. */
	resetsAtMs?: number;
}

export interface CliUsage {
	/** Maps to the statusline five_hour window ("Current session"). */
	fiveHour?: CliWindow;
	/** Maps to the statusline seven_day window ("Current week (all models)"). */
	sevenDay?: CliWindow;
	/** When this data was fetched (epoch ms). */
	fetchedAtMs: number;
}

const MONTHS: Record<string, number> = {
	jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5,
	jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11,
};

/** Wall-clock components an instant shows in a given IANA timezone. */
function wallClockInTz(epochMs: number, tz: string): { y: number; mo: number; d: number; h: number; mi: number } {
	const parts = new Intl.DateTimeFormat("en-US", {
		timeZone: tz,
		year: "numeric", month: "2-digit", day: "2-digit",
		hour: "2-digit", minute: "2-digit", hour12: false,
	}).formatToParts(new Date(epochMs));
	const get = (t: string) => Number(parts.find((p) => p.type === t)?.value);
	// hour may come back as "24" at midnight in some environments; normalize.
	const h = get("hour") % 24;
	return { y: get("year"), mo: get("month") - 1, d: get("day"), h, mi: get("minute") };
}

/** Epoch ms for a wall-clock time expressed in a named timezone (DST-aware). */
function epochInTz(y: number, mo: number, d: number, h: number, mi: number, tz: string): number {
	const guess = Date.UTC(y, mo, d, h, mi);
	const shown = wallClockInTz(guess, tz);
	const shownAsUTC = Date.UTC(shown.y, shown.mo, shown.d, shown.h, shown.mi);
	return guess + (guess - shownAsUTC);
}

/**
 * Parses a reset phrase like "Jul 10 at 1:30pm (Europe/Madrid)" or
 * "Jul 14 at 5am (Europe/Madrid)" into an epoch. The year is absent from the
 * text, so pick the occurrence nearest now (windows are at most ~7 days out).
 */
export function parseResetTime(phrase: string, nowMs: number): number | undefined {
	const m = phrase.match(/^([A-Za-z]{3,9})\s+(\d{1,2})\s+at\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm)\s*\(([^)]+)\)/i);
	if (!m) return undefined;
	const month = MONTHS[m[1].slice(0, 3).toLowerCase()];
	if (month === undefined) return undefined;
	const day = Number(m[2]);
	let hour = Number(m[3]) % 12;
	if (m[5].toLowerCase() === "pm") hour += 12;
	const minute = m[4] ? Number(m[4]) : 0;
	const tz = m[6].trim();

	const thisYear = wallClockInTz(nowMs, tz).y;
	let best: number | undefined;
	for (const year of [thisYear - 1, thisYear, thisYear + 1]) {
		let epoch: number;
		try {
			epoch = epochInTz(year, month, day, hour, minute, tz);
		} catch {
			return undefined;
		}
		// Prefer the occurrence closest to now but not more than ~2 days past.
		if (epoch >= nowMs - 2 * 86_400_000) {
			if (best === undefined || epoch < best) best = epoch;
		}
	}
	return best;
}

/** Extracts the session (5h) and weekly (7d) windows from `/usage` stdout. */
export function parseUsageOutput(text: string, nowMs: number): CliUsage | undefined {
	const window = (re: RegExp): CliWindow | undefined => {
		const m = text.match(re);
		if (!m) return undefined;
		const w: CliWindow = { usedPercentage: Number(m[1]) };
		if (m[2]) {
			const resets = parseResetTime(m[2].trim(), nowMs);
			if (resets !== undefined) w.resetsAtMs = resets;
		}
		return w;
	};
	const fiveHour = window(/Current session:\s*(\d+)%\s*used(?:\s*·\s*resets\s+([^\n]+?))?\s*(?:\n|$)/);
	const sevenDay = window(/Current week \(all models\):\s*(\d+)%\s*used(?:\s*·\s*resets\s+([^\n]+?))?\s*(?:\n|$)/);
	if (!fiveHour && !sevenDay) return undefined;
	return { fiveHour, sevenDay, fetchedAtMs: nowMs };
}

/** Locates the `claude` binary; the Stream Deck node process has a minimal PATH. */
function findClaudeBinary(): string | undefined {
	const candidates = [
		join(homedir(), ".local", "bin", "claude"),
		"/opt/homebrew/bin/claude",
		"/usr/local/bin/claude",
		"/usr/bin/claude",
	];
	for (const dir of (process.env.PATH ?? "").split(":")) {
		if (dir) candidates.push(join(dir, "claude"));
	}
	return candidates.find((p) => existsSync(p));
}

/** Per-account poll cadence. `/usage` is a subprocess + network call, so keep it slow. */
const POLL_MS = 60_000;
const EXEC_TIMEOUT_MS = 20_000;

/**
 * `claude "/usage" -p` frequently prints the header and the "contributing"
 * section but OMITS the "Current session: N%" / "Current week" percentage lines
 * (they depend on a rate-limit fetch that often doesn't land in print mode). So
 * when the account is logged in but the percentages are missing, retry a few
 * times rather than discarding the poll.
 */
const MAX_ATTEMPTS = 8;
const RETRY_DELAY_MS = 700;

const delay = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** True when output is from a logged-in account (even if percentages are absent). */
function looksLoggedIn(text: string): boolean {
	return /using your subscription|contributing to your limits/i.test(text);
}

/**
 * Periodically runs `claude "/usage" -p` for each logged-in install and exposes
 * fresh, account-wide rate-limit data — independent of any open session or the
 * VSCode panel. Only polls while at least one usage key is on the Stream Deck.
 */
class UsageCli extends EventEmitter {
	private data = new Map<string, CliUsage>();
	private timer: NodeJS.Timeout | undefined;
	private binary: string | undefined | null = undefined; // undefined=unchecked, null=missing
	private enabled = false;
	private polling = false;

	/** Called by the usage action when it appears; idempotent. */
	enable(): void {
		if (this.enabled) return;
		this.enabled = true;
		void this.pollAll();
		this.timer = setInterval(() => void this.pollAll(), POLL_MS);
		this.timer.unref();
	}

	/** Poll immediately (e.g. on a key press). Coalesces with any running poll. */
	forceRefresh(): void {
		streamDeck.logger.info("usage-cli: force refresh requested");
		void this.pollAll();
	}

	/** CLI usage for an install, or the active one when account is "auto". */
	get(account: string, activeInstall: string | undefined): CliUsage | undefined {
		if (account !== "auto") return this.data.get(account);
		if (activeInstall && this.data.has(activeInstall)) return this.data.get(activeInstall);
		// No activity hint — fall back to any install that returned data.
		return this.data.values().next().value;
	}

	private async pollAll(): Promise<void> {
		if (this.polling) return;
		if (this.binary === undefined) {
			this.binary = findClaudeBinary() ?? null;
			if (this.binary) streamDeck.logger.info(`usage-cli: using claude binary at ${this.binary}`);
			else streamDeck.logger.error("usage-cli: claude binary not found on PATH");
		}
		if (!this.binary) return;
		this.polling = true;
		try {
			let changed = false;
			for (const install of findClaudeInstalls()) {
				const usage = await this.pollOne(install.name, install.configDir);
				if (usage) {
					const prevPct = this.data.get(install.name)?.fiveHour?.usedPercentage;
					this.data.set(install.name, usage);
					changed = true;
					const pct = usage.fiveHour?.usedPercentage;
					streamDeck.logger.info(
						`usage-cli: ${install.name} 5h=${pct}% 7d=${usage.sevenDay?.usedPercentage}%` +
							(prevPct !== undefined && prevPct !== pct ? ` (was ${prevPct}%)` : ""),
					);
				}
			}
			if (changed) this.emit("update");
		} finally {
			this.polling = false;
		}
	}

	/**
	 * Runs `/usage -p` and parses it, retrying while the account is logged in but
	 * the percentage lines are missing (a common quirk of print mode). Returns
	 * undefined for a not-logged-in account (no retry) or after all attempts.
	 */
	private async pollOne(name: string, configDir: string): Promise<CliUsage | undefined> {
		for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
			const { text, err } = await this.runOnce(configDir);
			if (text) {
				const usage = parseUsageOutput(text, Date.now());
				if (usage) {
					if (attempt > 1) streamDeck.logger.info(`usage-cli: ${name} got percentages on attempt ${attempt}`);
					return usage;
				}
				if (!looksLoggedIn(text)) {
					streamDeck.logger.debug(`usage-cli: ${name} not logged in to the CLI`);
					return undefined;
				}
			} else {
				streamDeck.logger.debug(`usage-cli: ${name} attempt ${attempt} failed: ${err?.message}`);
			}
			if (attempt < MAX_ATTEMPTS) await delay(RETRY_DELAY_MS);
		}
		streamDeck.logger.info(`usage-cli: ${name} no percentages after ${MAX_ATTEMPTS} attempts`);
		return undefined;
	}

	private runOnce(configDir: string): Promise<{ text?: string; err?: Error }> {
		// The default install (~/.claude) authenticates WITHOUT CLAUDE_CONFIG_DIR;
		// its Keychain credentials are indexed differently than when the variable
		// is set explicitly, so passing CLAUDE_CONFIG_DIR=~/.claude reads as
		// logged-out. Only set the variable for non-default installs.
		const env = { ...process.env };
		if (configDir === join(homedir(), ".claude")) delete env.CLAUDE_CONFIG_DIR;
		else env.CLAUDE_CONFIG_DIR = configDir;
		return new Promise((resolve) => {
			execFile(
				this.binary as string,
				["/usage", "-p"],
				{
					cwd: homedir(),
					env,
					timeout: EXEC_TIMEOUT_MS,
					maxBuffer: 1024 * 1024,
				},
				(err, stdout) => {
					if (stdout && stdout.trim()) resolve({ text: stdout });
					else resolve({ err: err ?? new Error("empty output") });
				},
			);
		});
	}
}

export const usageCli = new UsageCli();
