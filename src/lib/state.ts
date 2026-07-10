import streamDeck from "@elgato/streamdeck";
import { EventEmitter } from "node:events";
import { existsSync, readFileSync, statSync, watch, type FSWatcher } from "node:fs";
import { findClaudeInstalls, gearshiftDir, legacyStateFilePath, stateFilePathFor } from "./paths";

/** One rate-limit window as reported by the statusline JSON. */
export interface RateLimitWindow {
	used_percentage?: number;
	/** Unix epoch seconds when the window resets. */
	resets_at?: number;
}

/** Shape of the statusline JSON we care about (fields may be absent). */
export interface ClaudeState {
	model?: { id?: string; display_name?: string };
	effort?: { level?: string };
	session_id?: string;
	workspace?: { current_dir?: string; project_dir?: string };
	rate_limits?: {
		five_hour?: RateLimitWindow;
		seven_day?: RateLimitWindow;
	};
	cost?: { total_cost_usd?: number };
	context_window?: { current_usage?: unknown };
}

/**
 * Fingerprint of the parts of the state that only move on real conversation
 * activity. Idle statusline re-runs (refreshInterval) rewrite the file with
 * only wall-clock counters changed, and must NOT count as activity — with two
 * sessions open, mtime-based "newest wins" flip-flops between installs on
 * every periodic write, visibly flickering the keys.
 */
function activitySignature(state: ClaudeState): string {
	return JSON.stringify([
		state.model?.id,
		state.effort?.level,
		state.session_id,
		state.rate_limits,
		state.context_window?.current_usage,
		state.cost?.total_cost_usd,
	]);
}

/** Which install's state to read: a specific install name or newest-wins. */
export type AccountChoice = "auto" | string;

interface FileState {
	state: ClaudeState;
	mtimeMs: number;
	/** When this install's activitySignature last changed. */
	activityMs: number;
	activitySig: string;
}

/**
 * Watches ~/.claude/gearshift/state-<install>.json (written by the statusline
 * hooks on every Claude Code statusline refresh). Emits "change" when the
 * newest model/effort changes and "limits" when any install's rate limits
 * change. Falls back to settings.json values until a statusline event arrives.
 */
class StateStore extends EventEmitter {
	/** Keyed by install name ("stable", "insiders") plus "legacy" for v1 files. */
	private files = new Map<string, FileState>();
	private fallback: ClaudeState = {};
	private watcher: FSWatcher | undefined;
	private pollTimer: NodeJS.Timeout | undefined;

	start(): void {
		this.fallback = this.readFallbackFromSettings();
		this.refresh();
		try {
			// Watch the directory: the hook replaces files via rename, which
			// some platforms report as a directory event rather than a file event.
			this.watcher = watch(gearshiftDir, () => this.refresh());
		} catch {
			// Directory may not exist yet; polling still covers us.
		}
		this.pollTimer = setInterval(() => this.refresh(), 1500);
		this.pollTimer.unref();
	}

	/** State for a specific install, or the most recently *active* one ("auto"). */
	stateFor(account: AccountChoice = "auto"): ClaudeState {
		if (account !== "auto") return this.files.get(account)?.state ?? {};
		let newest: FileState | undefined;
		for (const file of this.files.values()) {
			if (!newest || file.activityMs > newest.activityMs) newest = file;
		}
		return newest?.state ?? this.fallback;
	}

	get current(): ClaudeState {
		return this.stateFor("auto");
	}

	get modelDisplay(): string {
		const m = this.stateFor("auto").model;
		if (m?.display_name) return m.display_name;
		if (m?.id) return prettyModelName(m.id);
		return "?";
	}

	get modelId(): string {
		return this.stateFor("auto").model?.id ?? "";
	}

	get effortLevel(): string {
		return this.stateFor("auto").effort?.level ?? "";
	}

	rateLimit(window: "five_hour" | "seven_day", account: AccountChoice = "auto"): RateLimitWindow | undefined {
		return this.stateFor(account).rate_limits?.[window];
	}

	/** Install name whose statusline was most recently active (ignores legacy). */
	activeInstall(): string | undefined {
		let best: { key: string; activityMs: number } | undefined;
		for (const [key, file] of this.files) {
			if (key === "legacy") continue;
			if (!best || file.activityMs > best.activityMs) best = { key, activityMs: file.activityMs };
		}
		return best?.key;
	}

	private refresh(): void {
		const sources: Array<[string, string]> = findClaudeInstalls().map((i) => [i.name, stateFilePathFor(i.name)]);
		sources.push(["legacy", legacyStateFilePath]);

		const before = this.signatures();
		for (const [key, path] of sources) {
			try {
				if (!existsSync(path)) continue;
				const mtimeMs = statSync(path).mtimeMs;
				if (this.files.get(key)?.mtimeMs === mtimeMs) continue;
				const parsed = JSON.parse(readFileSync(path, "utf8")) as ClaudeState;
				const sig = activitySignature(parsed);
				const prev = this.files.get(key);
				const activityMs = prev && prev.activitySig === sig ? prev.activityMs : mtimeMs;
				this.files.set(key, { state: parsed, mtimeMs, activityMs, activitySig: sig });
			} catch (err) {
				// Partial writes are possible despite the tmp+rename dance; ignore and retry.
				streamDeck.logger.debug(`state refresh failed for ${key}: ${err}`);
			}
		}
		const after = this.signatures();
		if (before.modelEffort !== after.modelEffort) this.emit("change", this.stateFor("auto"));
		if (before.limits !== after.limits) this.emit("limits");
	}

	/** Compact snapshots used to fire events only on meaningful changes. */
	private signatures(): { modelEffort: string; limits: string } {
		const auto = this.stateFor("auto");
		const limits: Record<string, unknown> = {};
		for (const [key, file] of this.files) limits[key] = file.state.rate_limits ?? null;
		return {
			modelEffort: `${auto.model?.id}|${auto.effort?.level}`,
			limits: JSON.stringify(limits),
		};
	}

	/** Before any statusline event fires, seed from the newest settings.json. */
	private readFallbackFromSettings(): ClaudeState {
		let newest: { mtime: number; state: ClaudeState } | undefined;
		for (const install of findClaudeInstalls()) {
			try {
				if (!existsSync(install.settingsPath)) continue;
				const mtime = statSync(install.settingsPath).mtimeMs;
				const settings = JSON.parse(readFileSync(install.settingsPath, "utf8"));
				const state: ClaudeState = {};
				if (typeof settings.model === "string") {
					state.model = { id: settings.model, display_name: prettyModelName(settings.model) };
				}
				if (typeof settings.effortLevel === "string") {
					state.effort = { level: settings.effortLevel };
				}
				if (!newest || mtime > newest.mtime) newest = { mtime, state };
			} catch {
				// Unreadable settings file — skip it.
			}
		}
		return newest?.state ?? {};
	}
}

/** "claude-fable-5[1m]" -> "Fable 5", "opus[1m]" -> "Opus", "claude-sonnet-5" -> "Sonnet 5". */
export function prettyModelName(idOrAlias: string): string {
	let s = idOrAlias.replace(/\[.*?\]/g, "").trim();
	s = s.replace(/^claude-/, "");
	s = s.replace(/-\d{8}$/, ""); // date-stamped ids like -20251001
	return s
		.split("-")
		.filter(Boolean)
		.map((part) => (/^\d/.test(part) ? part : part[0].toUpperCase() + part.slice(1)))
		.join(" ");
}

/**
 * True when the configured alias/id (e.g. "sonnet", "claude-fable-5[1m]")
 * refers to the currently active model id/display name.
 */
export function matchesModel(target: string, currentId: string, currentDisplay: string): boolean {
	const norm = (v: string) => v.replace(/\[.*?\]/g, "").trim().toLowerCase();
	const t = norm(target);
	const id = norm(currentId);
	const display = norm(currentDisplay);
	if (!t) return false;
	return id === t || display === t || id.includes(t) || t.includes(id) || display.includes(t);
}

export const stateStore = new StateStore();
