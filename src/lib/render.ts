export interface KeyFace {
	/** Small uppercase label at the top, e.g. "MODEL". */
	label: string;
	/** Main value, e.g. "Fable 5" or "high". */
	value: string;
	/** Accent color for the bottom bar / value. */
	accent: string;
	/** Command sent, awaiting confirmation from the statusline. */
	pending?: boolean;
	/** In "set specific" mode: this key's target is the active one. */
	active?: boolean;
	/** In "set specific" mode but not active: render dimmed. */
	dimmed?: boolean;
}

function escXml(s: string): string {
	return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function fontSizeFor(value: string): number {
	const len = value.length;
	if (len <= 5) return 40;
	if (len <= 8) return 32;
	if (len <= 11) return 25;
	if (len <= 14) return 20;
	return 16;
}

/** Renders a 144x144 key face as an SVG data URI for setImage(). */
export function renderKey(face: KeyFace): string {
	const value = face.value || "—";
	const valueColor = face.pending ? "#f5c84b" : face.dimmed ? "#5d6275" : "#eceef5";
	const barColor = face.active ? face.accent : "#2a2c3a";
	const labelColor = face.dimmed ? "#4d5163" : "#8a8fa3";
	const pendingDots = face.pending
		? `<circle cx="60" cy="122" r="4" fill="#f5c84b"/><circle cx="72" cy="122" r="4" fill="#f5c84b" opacity="0.6"/><circle cx="84" cy="122" r="4" fill="#f5c84b" opacity="0.3"/>`
		: "";
	const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="144" height="144" viewBox="0 0 144 144">
  <rect width="144" height="144" rx="20" fill="#171923"/>
  <rect x="10" y="10" width="124" height="124" rx="14" fill="#1e2130"/>
  <rect x="24" y="126" width="96" height="5" rx="2.5" fill="${barColor}"/>
  <text x="72" y="40" font-family="Helvetica, Arial, sans-serif" font-size="15" font-weight="600" letter-spacing="2.5" fill="${labelColor}" text-anchor="middle">${escXml(face.label.toUpperCase())}</text>
  <text x="72" y="88" font-family="Helvetica, Arial, sans-serif" font-size="${fontSizeFor(value)}" font-weight="700" fill="${valueColor}" text-anchor="middle">${escXml(value)}</text>
  ${pendingDots}
</svg>`;
	return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

export interface UsageFace {
	/** Small uppercase label at the top, e.g. "5H LIMIT". */
	label: string;
	/** Big percentage text, e.g. "62%" (already formatted, "—" when unknown). */
	percent: string;
	/** Countdown line under the percentage, e.g. "2h 14m". */
	countdown: string;
	/** 0..1 fraction the bottom bar is filled with (remaining share). */
	fraction: number;
	/** Accent color for the percentage and the bar fill. */
	accent: string;
}

/** Renders a 144x144 usage key face (percent + countdown + progress bar). */
export function renderUsageKey(face: UsageFace): string {
	const width = Math.round(96 * Math.min(1, Math.max(0, face.fraction)));
	const fill = width > 0 ? `<rect x="24" y="120" width="${width}" height="7" rx="3.5" fill="${face.accent}"/>` : "";
	// Longer labels (account tags like "5H · INSIDERS") get tighter type.
	const labelSize = face.label.length <= 9 ? 15 : 12;
	const labelSpacing = face.label.length <= 9 ? 2.5 : 1.2;
	const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="144" height="144" viewBox="0 0 144 144">
  <rect width="144" height="144" rx="20" fill="#171923"/>
  <rect x="10" y="10" width="124" height="124" rx="14" fill="#1e2130"/>
  <text x="72" y="38" font-family="Helvetica, Arial, sans-serif" font-size="${labelSize}" font-weight="600" letter-spacing="${labelSpacing}" fill="#8a8fa3" text-anchor="middle">${escXml(face.label.toUpperCase())}</text>
  <text x="72" y="80" font-family="Helvetica, Arial, sans-serif" font-size="38" font-weight="700" fill="${face.accent}" text-anchor="middle">${escXml(face.percent)}</text>
  <text x="72" y="106" font-family="Helvetica, Arial, sans-serif" font-size="17" font-weight="600" fill="#a7acbf" text-anchor="middle">${escXml(face.countdown)}</text>
  <rect x="24" y="120" width="96" height="7" rx="3.5" fill="#2a2c3a"/>
  ${fill}
</svg>`;
	return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

/** Green while plenty remains, amber when tight, red when nearly spent. */
export function usageAccent(remainingPct: number): string {
	if (remainingPct <= 10) return "#e8564c";
	if (remainingPct <= 25) return "#f5c84b";
	return "#4cc47f";
}

export const MODEL_ACCENT = "#e88a4c";
export const EFFORT_ACCENTS: Record<string, string> = {
	low: "#7f8ea3",
	medium: "#4c9ee8",
	high: "#9a6ee8",
	xhigh: "#e85c9e",
	max: "#e8564c",
};
export const EFFORT_FALLBACK_ACCENT = "#4c9ee8";
