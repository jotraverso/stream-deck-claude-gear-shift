import streamDeck, {
	action,
	DidReceiveSettingsEvent,
	KeyDownEvent,
	SendToPluginEvent,
	SingletonAction,
	WillAppearEvent,
	type JsonValue,
} from "@elgato/streamdeck";
import { accountEmail, findClaudeInstalls } from "../lib/paths";
import { renderUsageKey, usageAccent } from "../lib/render";
import { stateStore, type AccountChoice, type RateLimitWindow } from "../lib/state";
import { usageCli } from "../lib/usage-cli";

type UsageSettings = {
	/** Which rate-limit window to show. */
	window?: "five_hour" | "seven_day";
	/** Show the remaining share (default) or the used share. */
	display?: "remaining" | "used";
	/** Claude install/account to read: "auto" or an install name ("stable", "insiders"). */
	account?: AccountChoice;
};

const WINDOW_TAGS: Record<"five_hour" | "seven_day", string> = {
	five_hour: "5h",
	seven_day: "7d",
};

/** How long a key press keeps showing the other window before reverting. */
const PEEK_MS = 5000;

/** Redraw cadence so the countdown ticks even when Claude is idle. */
const TICK_MS = 30_000;

function formatCountdown(msLeft: number): string {
	const totalMin = Math.ceil(msLeft / 60_000);
	if (totalMin < 1) return "<1m";
	const days = Math.floor(totalMin / 1440);
	const hours = Math.floor((totalMin % 1440) / 60);
	const minutes = totalMin % 60;
	if (days > 0) return `${days}d ${hours}h`;
	if (hours > 0) return `${hours}h ${minutes}m`;
	return `${minutes}m`;
}

@action({ UUID: "com.redk.claude-gearshift.usage" })
export class UsageMonitor extends SingletonAction<UsageSettings> {
	/** While set, show the window opposite to the configured one (peek). */
	private peekTimer: NodeJS.Timeout | undefined;
	private peeking = false;
	/**
	 * Settings cached per visible action, so the periodic redraw never calls
	 * getSettings(). A getSettings() request on the 30 s countdown timer turned
	 * out to destabilise the Stream Deck WebSocket (the app closed it with a
	 * 1006 frame, recycling the plugin every ~40 s); reading only from cache and
	 * pushing setImage() avoids that request/response round-trip on a timer.
	 */
	private settings = new Map<string, UsageSettings>();

	constructor() {
		super();
		stateStore.on("limits", () => void this.renderAll());
		usageCli.on("update", () => void this.renderAll());
		const ticker = setInterval(() => void this.renderAll(), TICK_MS);
		ticker.unref();
	}

	override async onWillAppear(ev: WillAppearEvent<UsageSettings>): Promise<void> {
		// Start the CLI poller only now that a usage key is actually on the deck.
		usageCli.enable();
		this.settings.set(ev.action.id, ev.payload.settings);
		await this.renderOne(ev.action, ev.payload.settings);
	}

	override async onDidReceiveSettings(ev: DidReceiveSettingsEvent<UsageSettings>): Promise<void> {
		this.settings.set(ev.action.id, ev.payload.settings);
		await this.renderOne(ev.action, ev.payload.settings);
	}

	/** Feeds the "Account" dropdown in the property inspector (sdpi datasource). */
	override async onSendToPlugin(ev: SendToPluginEvent<JsonValue, UsageSettings>): Promise<void> {
		const payload = ev.payload as { event?: string } | undefined;
		if (payload?.event !== "getAccounts") return;
		const items = [
			{ label: "Auto (latest activity)", value: "auto" },
			...findClaudeInstalls().map((install) => ({
				label: `${accountEmail(install) ?? install.configDir} — ${install.name}`,
				value: install.name,
			})),
		];
		await streamDeck.ui.current?.sendToPropertyInspector({ event: "getAccounts", items });
	}

	/** Press to force an immediate refresh and peek at the other window (5h ⇄ 7d). */
	override async onKeyDown(ev: KeyDownEvent<UsageSettings>): Promise<void> {
		// Kick a fresh CLI poll; the "update" event redraws when it lands.
		usageCli.forceRefresh();
		this.peeking = !this.peeking;
		if (this.peekTimer) clearTimeout(this.peekTimer);
		if (this.peeking) {
			this.peekTimer = setTimeout(() => {
				this.peeking = false;
				void this.renderAll();
			}, PEEK_MS);
		}
		await this.renderAll();
	}

	/** Redraw every visible key from cached settings — never getSettings() here. */
	private async renderAll(): Promise<void> {
		for (const visible of this.actions) {
			let s = this.settings.get(visible.id);
			if (!s) {
				// First sight of this key outside an event — seed the cache once.
				s = await visible.getSettings();
				this.settings.set(visible.id, s);
			}
			await this.renderOne(visible, s);
		}
	}

	private async renderOne(
		target: { setImage(image: string): Promise<void> },
		settings: UsageSettings,
	): Promise<void> {
		const configured = settings.window === "seven_day" ? "seven_day" : "five_hour";
		const shown = this.peeking ? (configured === "five_hour" ? "seven_day" : "five_hour") : configured;
		const account = settings.account ?? "auto";
		const reading = this.read(shown, account);
		await target.setImage(renderUsageKey(this.face(shown, account, reading, settings.display ?? "remaining")));
	}

	/**
	 * Preferred source is the `/usage` CLI (fresh, account-wide, session
	 * independent); falls back to the statusline rate_limits when the CLI has
	 * no data for that account (e.g. not logged in to the CLI).
	 */
	private read(
		window: "five_hour" | "seven_day",
		account: AccountChoice,
	): { usedPct: number; resetsAtMs?: number } | undefined {
		const cli = usageCli.get(account, stateStore.activeInstall());
		const cliWin = window === "five_hour" ? cli?.fiveHour : cli?.sevenDay;
		if (cliWin) return { usedPct: cliWin.usedPercentage, resetsAtMs: cliWin.resetsAtMs };

		const limit: RateLimitWindow | undefined = stateStore.rateLimit(window, account);
		if (limit && typeof limit.used_percentage === "number") {
			return {
				usedPct: limit.used_percentage,
				resetsAtMs: typeof limit.resets_at === "number" ? limit.resets_at * 1000 : undefined,
			};
		}
		return undefined;
	}

	private face(
		window: "five_hour" | "seven_day",
		account: AccountChoice,
		reading: { usedPct: number; resetsAtMs?: number } | undefined,
		display: "remaining" | "used",
	): Parameters<typeof renderUsageKey>[0] {
		// A pinned account is part of the label so two keys side by side stay tellable apart.
		const label = account === "auto" ? `${WINDOW_TAGS[window]} limit` : `${WINDOW_TAGS[window]} · ${account}`;
		if (!reading) {
			return { label, percent: "—", countdown: "no data", fraction: 0, accent: "#5d6275" };
		}

		const msLeft = reading.resetsAtMs !== undefined ? reading.resetsAtMs - Date.now() : NaN;
		// Past the reset time the data is stale: the window has already
		// refreshed, so remaining is back to 100% until the next poll.
		const expired = !Number.isNaN(msLeft) && msLeft <= 0;
		const used = expired ? 0 : Math.min(100, Math.max(0, reading.usedPct));
		const remaining = 100 - used;

		return {
			label,
			percent: `${Math.round(display === "used" ? used : remaining)}%`,
			countdown: expired || Number.isNaN(msLeft) ? "—" : formatCountdown(msLeft),
			fraction: remaining / 100,
			accent: usageAccent(remaining),
		};
	}
}
