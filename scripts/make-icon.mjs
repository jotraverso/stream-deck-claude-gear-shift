// Generates imgs/plugin-icon.png (and @2x) — a gearshift gate on a dark tile.
// Pure Node: rasterizes simple shapes into RGBA and encodes a PNG via zlib.
import { deflateSync } from "node:zlib";
import { writeFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const outDir = join(root, "com.redk.claude-gearshift.sdPlugin", "imgs");
mkdirSync(outDir, { recursive: true });

function hex(c) {
	return [parseInt(c.slice(1, 3), 16), parseInt(c.slice(3, 5), 16), parseInt(c.slice(5, 7), 16)];
}

function render(size) {
	const s = size / 256; // design coordinates are 256-based
	const px = new Uint8Array(size * size * 4); // transparent background
	const put = (x, y, [r, g, b]) => {
		const i = (y * size + x) * 4;
		px[i] = r; px[i + 1] = g; px[i + 2] = b; px[i + 3] = 255;
	};
	const roundedRect = (x0, y0, w, h, rad, color) => {
		for (let y = 0; y < h * s; y++) {
			for (let x = 0; x < w * s; x++) {
				const dx = Math.max(rad * s - x, x - (w * s - rad * s), 0);
				const dy = Math.max(rad * s - y, y - (h * s - rad * s), 0);
				if (dx * dx + dy * dy <= rad * s * rad * s) put(Math.round(x0 * s + x), Math.round(y0 * s + y), color);
			}
		}
	};
	const rect = (x0, y0, w, h, color) => roundedRect(x0, y0, w, h, 0, color);
	const circle = (cx, cy, rad, color) => {
		for (let y = Math.floor((cy - rad) * s); y <= (cy + rad) * s; y++) {
			for (let x = Math.floor((cx - rad) * s); x <= (cx + rad) * s; x++) {
				const dx = x - cx * s, dy = y - cy * s;
				if (dx * dx + dy * dy <= rad * s * rad * s && x >= 0 && y >= 0 && x < size && y < size) put(x, y, color);
			}
		}
	};

	roundedRect(0, 0, 256, 256, 48, hex("#1e2130"));
	rect(72, 72, 16, 112, hex("#3a3e52"));
	rect(168, 72, 16, 112, hex("#3a3e52"));
	rect(72, 120, 112, 16, hex("#3a3e52"));
	circle(80, 72, 16, hex("#e88a4c"));
	circle(176, 72, 16, hex("#4c9ee8"));
	circle(80, 184, 16, hex("#5d6275"));
	circle(176, 184, 16, hex("#9a6ee8"));
	circle(128, 128, 22, hex("#eceef5"));
	return px;
}

function crc32(buf) {
	let c, table = [];
	for (let n = 0; n < 256; n++) {
		c = n;
		for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
		table[n] = c >>> 0;
	}
	let crc = 0xffffffff;
	for (const b of buf) crc = table[(crc ^ b) & 0xff] ^ (crc >>> 8);
	return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
	const len = Buffer.alloc(4);
	len.writeUInt32BE(data.length);
	const body = Buffer.concat([Buffer.from(type), data]);
	const crc = Buffer.alloc(4);
	crc.writeUInt32BE(crc32(body));
	return Buffer.concat([len, body, crc]);
}

function encodePng(px, size) {
	const raw = Buffer.alloc(size * (size * 4 + 1));
	for (let y = 0; y < size; y++) {
		raw[y * (size * 4 + 1)] = 0; // filter: none
		Buffer.from(px.buffer, y * size * 4, size * 4).copy(raw, y * (size * 4 + 1) + 1);
	}
	const ihdr = Buffer.alloc(13);
	ihdr.writeUInt32BE(size, 0);
	ihdr.writeUInt32BE(size, 4);
	ihdr[8] = 8; ihdr[9] = 6; // 8-bit RGBA
	return Buffer.concat([
		Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
		chunk("IHDR", ihdr),
		chunk("IDAT", deflateSync(raw)),
		chunk("IEND", Buffer.alloc(0)),
	]);
}

for (const [size, name] of [[256, "plugin-icon.png"], [512, "plugin-icon@2x.png"]]) {
	writeFileSync(join(outDir, name), encodePng(render(size), size));
	console.log(`wrote ${name} (${size}x${size})`);
}
