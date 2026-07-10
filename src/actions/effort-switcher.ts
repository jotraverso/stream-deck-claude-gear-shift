import { action, KeyDownEvent, SingletonAction, WillAppearEvent } from "@elgato/streamdeck";
import streamDeck from "@elgato/streamdeck";
import { sendSlashCommand } from "../lib/injector";
import { renderKey, EFFORT_ACCENTS, EFFORT_FALLBACK_ACCENT } from "../lib/render";
import { stateStore } from "../lib/state";

type EffortSettings = {
	/** "cycle" steps through the list below; "set" always switches to `target`. */
	behavior?: "cycle" | "set";
	/** Comma-separated effort levels for cycle mode. */
	efforts?: string;
	/** Effort for "set" mode, e.g. "high". */
	target?: string;
	app?: string;
	focusFirst?: boolean;
};

const DEFAULT_EFFORTS = "low, medium, high, xhigh, max";

/** Repeated presses advance the cycle on-key; the command is sent once the presses settle. */
const SEND_DEBOUNCE_MS = 900;

function parseEfforts(raw: string | undefined): string[] {
	return (raw?.trim() ? raw : DEFAULT_EFFORTS)
		.split(",")
		.map((p) => p.trim().toLowerCase())
		.filter(Boolean);
}

@action({ UUID: "com.redk.claude-gearshift.effort" })
export class EffortSwitcher extends SingletonAction<EffortSettings> {
	/** Last level selected by pressing the key; see ModelSwitcher.cursor. */
	private cursor: string | undefined;
	private sending = false;
	private debounceTimer: NodeJS.Timeout | undefined;

	constructor() {
		super();
		stateStore.on("change", () => {
			this.cursor = undefined;
			this.sending = false;
			void this.renderAll();
		});
	}

	override async onWillAppear(ev: WillAppearEvent<EffortSettings>): Promise<void> {
		await this.renderOne(ev.action, ev.payload.settings);
	}

	override async onDidReceiveSettings(): Promise<void> {
		await this.renderAll();
	}

	override async onKeyDown(ev: KeyDownEvent<EffortSettings>): Promise<void> {
		const settings = ev.payload.settings;
		if (settings.behavior === "set") {
			const target = settings.target?.trim().toLowerCase();
			if (!target) {
				await ev.action.showAlert();
				return;
			}
			this.cursor = target;
			await this.send(target, settings, 0);
			return;
		}

		const efforts = parseEfforts(settings.efforts);
		if (efforts.length === 0) {
			await ev.action.showAlert();
			return;
		}
		const current = this.cursor ?? stateStore.effortLevel.toLowerCase();
		this.cursor = efforts[(efforts.indexOf(current) + 1) % efforts.length];
		await this.send(this.cursor, settings, SEND_DEBOUNCE_MS);
	}

	private async send(level: string, settings: EffortSettings, debounceMs: number): Promise<void> {
		if (this.debounceTimer) clearTimeout(this.debounceTimer);
		this.sending = true;
		await this.renderAll();
		this.debounceTimer = setTimeout(async () => {
			try {
				await sendSlashCommand(`/effort ${level}`, {
					app: settings.app || "auto",
					focusFirst: settings.focusFirst !== false,
				});
			} catch (err) {
				streamDeck.logger.error(`Effort switch failed: ${err}`);
				this.cursor = undefined;
				for (const visible of this.actions) await visible.showAlert();
			} finally {
				this.sending = false;
				await this.renderAll();
			}
		}, debounceMs);
	}

	private async renderAll(): Promise<void> {
		for (const visible of this.actions) {
			const settings = await visible.getSettings();
			await this.renderOne(visible, settings);
		}
	}

	private async renderOne(
		target: { setImage(image: string): Promise<void> },
		settings: EffortSettings,
	): Promise<void> {
		const isSet = settings.behavior === "set";
		const current = stateStore.effortLevel;
		const shownValue = this.cursor ?? (isSet ? (settings.target || "?").toLowerCase() : current);
		const active =
			isSet && !this.cursor && !!settings.target && settings.target.trim().toLowerCase() === current.toLowerCase();
		await target.setImage(
			renderKey({
				label: "effort",
				value: shownValue,
				accent: EFFORT_ACCENTS[shownValue] ?? EFFORT_FALLBACK_ACCENT,
				pending: this.sending,
				active,
				dimmed: isSet && !active && !this.sending && !this.cursor,
			}),
		);
	}
}
