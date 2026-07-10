import { action, KeyDownEvent, SingletonAction, WillAppearEvent } from "@elgato/streamdeck";
import streamDeck from "@elgato/streamdeck";
import { sendSlashCommand } from "../lib/injector";
import { renderKey, MODEL_ACCENT } from "../lib/render";
import { matchesModel, prettyModelName, stateStore } from "../lib/state";

type ModelSettings = {
	/** "cycle" steps through the list below; "set" always switches to `target`. */
	behavior?: "cycle" | "set";
	/** One model per line, `value|Label` or just `value`. Used by cycle mode. */
	models?: string;
	/** Model for "set" mode, e.g. "sonnet" or "claude-fable-5[1m]". */
	target?: string;
	app?: string;
	focusFirst?: boolean;
};

// Least to most capable. Remove the fable line in the key's settings if your
// account doesn't have access to Fable/Mythos-tier models.
const DEFAULT_MODELS = "haiku|Haiku\nsonnet|Sonnet\nopus|Opus\nfable|Fable 5";

/** Repeated presses advance the cycle on-key; the command is sent once the presses settle. */
const SEND_DEBOUNCE_MS = 900;

interface ModelEntry {
	value: string;
	label: string;
}

function parseModels(raw: string | undefined): ModelEntry[] {
	const lines = (raw?.trim() ? raw : DEFAULT_MODELS).split("\n");
	const entries: ModelEntry[] = [];
	for (const line of lines) {
		const trimmed = line.trim();
		if (!trimmed) continue;
		const [value, label] = trimmed.split("|").map((p) => p.trim());
		if (value) entries.push({ value, label: label || prettyModelName(value) });
	}
	return entries;
}

@action({ UUID: "com.redk.claude-gearshift.model" })
export class ModelSwitcher extends SingletonAction<ModelSettings> {
	/**
	 * Last value selected by pressing the key. Source of truth for both the
	 * display and the next cycle step until the statusline confirms a change —
	 * the state file only refreshes on statusline events, so it lags behind
	 * presses (or never updates for sessions started before the hook install).
	 */
	private cursor: ModelEntry | undefined;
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

	override async onWillAppear(ev: WillAppearEvent<ModelSettings>): Promise<void> {
		await this.renderOne(ev.action, ev.payload.settings);
	}

	override async onDidReceiveSettings(): Promise<void> {
		await this.renderAll();
	}

	override async onKeyDown(ev: KeyDownEvent<ModelSettings>): Promise<void> {
		const settings = ev.payload.settings;
		if (settings.behavior === "set") {
			const target = settings.target?.trim();
			if (!target) {
				await ev.action.showAlert();
				return;
			}
			this.cursor = { value: target, label: prettyModelName(target) };
			await this.send(this.cursor, settings, 0);
			return;
		}

		const entries = parseModels(settings.models);
		if (entries.length === 0) {
			await ev.action.showAlert();
			return;
		}
		// Advance from the pressed cursor when one is in flight, otherwise from
		// whatever the statusline last reported.
		const baseIdx = this.cursor
			? entries.findIndex((e) => e.value === this.cursor!.value)
			: entries.findIndex((e) => matchesModel(e.value, stateStore.modelId, stateStore.modelDisplay));
		this.cursor = entries[(baseIdx + 1) % entries.length];
		await this.send(this.cursor, settings, SEND_DEBOUNCE_MS);
	}

	private async send(entry: ModelEntry, settings: ModelSettings, debounceMs: number): Promise<void> {
		if (this.debounceTimer) clearTimeout(this.debounceTimer);
		this.sending = true;
		await this.renderAll();
		this.debounceTimer = setTimeout(async () => {
			try {
				await sendSlashCommand(`/model ${entry.value}`, {
					app: settings.app || "auto",
					focusFirst: settings.focusFirst !== false,
				});
			} catch (err) {
				streamDeck.logger.error(`Model switch failed: ${err}`);
				this.cursor = undefined;
				for (const visible of this.actions) await visible.showAlert();
			} finally {
				// Keep showing the sent value; the pending dots stop. The state
				// change event (when the statusline catches up) re-syncs the key.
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
		settings: ModelSettings,
	): Promise<void> {
		const isSet = settings.behavior === "set";
		const shownValue = this.cursor?.label ?? (isSet ? prettyModelName(settings.target || "?") : stateStore.modelDisplay);
		const active =
			isSet &&
			!!settings.target &&
			!this.cursor &&
			matchesModel(settings.target, stateStore.modelId, stateStore.modelDisplay);
		await target.setImage(
			renderKey({
				label: "model",
				value: shownValue,
				accent: MODEL_ACCENT,
				pending: this.sending,
				active,
				dimmed: isSet && !active && !this.sending && !this.cursor,
			}),
		);
	}
}
