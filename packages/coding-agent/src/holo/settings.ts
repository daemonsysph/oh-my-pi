/**
 * Settings for the holographic memory backend. Declaration order is the
 * settings-panel order; `config/all-settings.ts` registers the domain.
 */
import { register } from "../config/registry";

const ui = {
	tab: "memory",
	group: "Holographic",
	condition: "holoActive",
} as const;

export const cfgHoloNativePath = register({
	id: "holo.nativePath",
	env: "HOLO_NATIVE",
	type: "string",
	default: undefined,
	ui: {
		...ui,
		label: "Holo Native Library",
		description:
			"Optional path to holo_native.dll. Empty uses HOLO_NATIVE or the library embedded in the omp-holo binary.",
	},
});

export const cfgHoloDbPath = register({
	id: "holo.dbPath",
	env: "HOLO_DB",
	type: "string",
	default: undefined,
	ui: {
		...ui,
		label: "Holo DB Path",
		description: "Optional SQLite path; a leading ~ is the home directory. Defaults to the agent memories directory.",
	},
});

export const cfgHoloFastembedDir = register({
	id: "holo.fastembedDir",
	env: "HOLO_FASTEMBED_CACHE_DIR",
	type: "string",
	default: undefined,
	ui: {
		...ui,
		label: "Holo Embedding Cache",
		description: "Optional FASTEMBED_CACHE_DIR for the MiniLM model. Defaults to the agent cache directory.",
	},
});

export const cfgHoloAutoRecall = register({
	id: "holo.autoRecall",
	type: "boolean",
	default: true,
	ui: {
		...ui,
		label: "Holo Auto Recall",
		description: "Recall holographic memories into the first turn of each session",
	},
});

export const cfgHoloAutoRetain = register({
	id: "holo.autoRetain",
	type: "boolean",
	default: true,
	ui: {
		...ui,
		label: "Holo Auto Retain",
		description: "Save completed conversation turns into holographic memory",
	},
});

export const cfgHoloRetainEveryNTurns = register({
	id: "holo.retainEveryNTurns",
	type: "number",
	default: 1,
	ui: {
		...ui,
		label: "Holo Retain Every N Turns",
		description: "Minimum completed user turns between automatic saves",
	},
});

export const cfgHoloRecallLimit = register({
	id: "holo.recallLimit",
	type: "number",
	default: 8,
	ui: {
		...ui,
		label: "Holo Recall Limit",
		description: "Maximum memories injected into the first turn",
	},
});

export const cfgHoloMinTrust = register({
	id: "holo.minTrust",
	type: "number",
	default: 0.7,
	ui: {
		...ui,
		label: "Holo Recall Trust Floor",
		description: "Minimum trust for first-turn and pre-compaction recall",
	},
});

export const cfgHoloInjectionTokenLimit = register({
	id: "holo.injectionTokenLimit",
	type: "number",
	default: 5000,
	ui: {
		...ui,
		label: "Holo Injection Token Limit",
		description: "Approximate token cap for the holographic instructions and recall block",
	},
});

export const cfgHoloNoEmbed = register({
	id: "holo.noEmbed",
	type: "boolean",
	default: false,
	ui: {
		...ui,
		label: "Holo FTS Only",
		description: "Open the store without MiniLM embeddings; retrieval uses FTS5 BM25 only",
	},
});

export const cfgHoloDebug = register({
	id: "holo.debug",
	type: "boolean",
	default: false,
	ui: {
		...ui,
		label: "Holo Debug Logging",
		description: "Log holographic backend lifecycle details",
	},
});
