import streamDeck, { LogLevel } from "@elgato/streamdeck";
import { EffortSwitcher } from "./actions/effort-switcher";
import { ModelSwitcher } from "./actions/model-switcher";
import { UsageMonitor } from "./actions/usage-monitor";
import { installStatuslineHooks } from "./lib/installer";
import { stateStore } from "./lib/state";

streamDeck.logger.setLevel(LogLevel.INFO);

{
	// The @elgato/streamdeck WebSocket client throws an uncaught RangeError
	// ("Invalid WebSocket frame: invalid status code 1006") when the connection to
	// the Stream Deck app closes abnormally — e.g. every time the app or plugin is
	// restarted. Left unhandled it kills the process and Stream Deck respawns it in
	// a tight crash loop. The error is benign (the client reconnects), so swallow
	// this specific case and let anything else crash as usual.
	process.on("uncaughtException", (err) => {
		if (err instanceof RangeError && /Invalid WebSocket frame|1006/.test(err.message)) {
			streamDeck.logger.warn(`Ignoring benign WebSocket close: ${err.message}`);
			return;
		}
		streamDeck.logger.error(`Uncaught exception: ${err?.stack ?? err}`);
		throw err;
	});
}

// Make sure every Claude Code install pipes its statusline JSON to our state
// file — that is how the keys know the current model and effort.
try {
	installStatuslineHooks();
} catch (err) {
	streamDeck.logger.error(`Statusline hook installation failed: ${err}`);
}

stateStore.start();

streamDeck.actions.registerAction(new ModelSwitcher());
streamDeck.actions.registerAction(new EffortSwitcher());
streamDeck.actions.registerAction(new UsageMonitor());

streamDeck.connect();
