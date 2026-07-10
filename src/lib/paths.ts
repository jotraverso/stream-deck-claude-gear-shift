import { existsSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export interface ClaudeInstall {
	/** Short identifier used in generated file names, e.g. "stable" | "insiders". */
	name: string;
	/** Config directory, e.g. ~/.claude */
	configDir: string;
	/** Path to settings.json inside the config dir. */
	settingsPath: string;
}

/** Directory where Gearshift keeps its state file and generated hook scripts. */
export const gearshiftDir = join(homedir(), ".claude", "gearshift");

/** Per-install state file written by the v2 statusline hooks. */
export function stateFilePathFor(installName: string): string {
	return join(gearshiftDir, `state-${installName}.json`);
}

/** Single shared state file written by v1 hooks (kept as a read-only fallback). */
export const legacyStateFilePath = join(gearshiftDir, "state.json");

/**
 * Account email for an install, read from its Claude Code config JSON:
 * ~/.claude.json for the default install, <configDir>/.claude.json when
 * CLAUDE_CONFIG_DIR points elsewhere (e.g. ~/.claude-insiders).
 */
export function accountEmail(install: ClaudeInstall): string | undefined {
	for (const candidate of [join(install.configDir, ".claude.json"), `${install.configDir}.json`]) {
		try {
			if (!existsSync(candidate)) continue;
			const config = JSON.parse(readFileSync(candidate, "utf8")) as {
				oauthAccount?: { emailAddress?: string };
			};
			const email = config.oauthAccount?.emailAddress;
			if (email) return email;
		} catch {
			// Unreadable config — try the next candidate.
		}
	}
	return undefined;
}

/**
 * All Claude Code installations found on this machine: every ~/.claude*
 * directory that looks like a config dir. ~/.claude is named "stable";
 * ~/.claude-<x> (e.g. custom CLAUDE_CONFIG_DIR locations) are named "<x>".
 */
export function findClaudeInstalls(): ClaudeInstall[] {
	const installs: ClaudeInstall[] = [];
	let entries;
	try {
		entries = readdirSync(homedir(), { withFileTypes: true });
	} catch {
		return installs;
	}
	for (const entry of entries) {
		if (!entry.isDirectory()) continue;
		const match = entry.name.match(/^\.claude(?:-(.+))?$/);
		if (!match) continue;
		const configDir = join(homedir(), entry.name);
		if (!looksLikeClaudeConfigDir(configDir)) continue;
		const name = (match[1] ?? "stable").toLowerCase().replace(/[^a-z0-9_-]/g, "-");
		installs.push({ name, configDir, settingsPath: join(configDir, "settings.json") });
	}
	return installs.sort((a, b) => a.name.localeCompare(b.name));
}

/** Guards against unrelated dot-directories that merely share the prefix. */
function looksLikeClaudeConfigDir(dir: string): boolean {
	return ["settings.json", ".claude.json", ".credentials.json", "projects"].some((marker) =>
		existsSync(join(dir, marker)),
	);
}
