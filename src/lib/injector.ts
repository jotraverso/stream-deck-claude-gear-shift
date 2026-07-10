import streamDeck from "@elgato/streamdeck";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

/** Editor apps we recognize, keyed by their System Events process name. */
const KNOWN_EDITORS: Record<string, string> = {
	"Code": "Visual Studio Code",
	"Code - Insiders": "Visual Studio Code - Insiders",
	"Cursor": "Cursor",
	"Windsurf": "Windsurf",
};

export interface InjectOptions {
	/** App to target; "auto" targets the frontmost known editor. */
	app: string;
	/** Send ⌘⎋ to focus the Claude Code panel before typing. */
	focusFirst: boolean;
}

function escAppleScript(s: string): string {
	return s.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

async function osascript(lines: string[]): Promise<string> {
	const args = lines.flatMap((l) => ["-e", l]);
	const { stdout } = await execFileAsync("osascript", args, { timeout: 15_000 });
	return stdout.trim();
}

async function resolveApp(app: string): Promise<string> {
	if (app !== "auto") return app;
	try {
		const frontmost = await osascript([
			'tell application "System Events" to get name of first application process whose frontmost is true',
		]);
		if (KNOWN_EDITORS[frontmost]) return KNOWN_EDITORS[frontmost];
	} catch {
		// fall through to default
	}
	return "Visual Studio Code";
}

// Injections are serialized: two overlapping AppleScript sessions interleave
// their keystrokes and produce garbage like "/effort" with no argument.
let injectionQueue: Promise<unknown> = Promise.resolve();

/**
 * Types a slash command (e.g. "/model sonnet") into the Claude Code panel of
 * the target editor and presses Enter. This is the only mechanism that
 * changes an already-running conversation: Claude Code reads `model` from
 * settings.json at startup only, so external edits never affect live
 * sessions. Requires macOS Accessibility permission for the Stream Deck app.
 */
export function sendSlashCommand(command: string, opts: InjectOptions): Promise<void> {
	const run = injectionQueue.then(() => doSendSlashCommand(command, opts));
	injectionQueue = run.catch(() => {});
	return run;
}

async function doSendSlashCommand(command: string, opts: InjectOptions): Promise<void> {
	const app = await resolveApp(opts.app);
	streamDeck.logger.info(`Injecting "${command}" into "${app}" (focusFirst=${opts.focusFirst})`);

	const lines = [
		`tell application "${escAppleScript(app)}" to activate`,
		"delay 0.35",
		'tell application "System Events"',
	];
	if (opts.focusFirst) {
		// ⌘⎋ is the Claude Code extension's "focus Claude" shortcut. Note it
		// toggles: if the panel already has focus this moves focus away, which
		// is why the property inspector lets users turn this off.
		lines.push("key code 53 using {command down}", "delay 0.5");
	}
	lines.push(
		`keystroke "${escAppleScript(command)}"`,
		"delay 0.2",
		"key code 36",
		"end tell",
	);
	await osascript(lines);
}
