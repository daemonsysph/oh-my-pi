import { homedir } from "node:os";
import { join } from "node:path";

import embeddedHoloPath from "../../native/holo_native.dll" with { type: "file" };
import type { Settings } from "../config/settings";
import { cfgHoloDbPath, cfgHoloFastembedDir, cfgHoloNativePath, cfgHoloNoEmbed, cfgHoloDebug } from "./settings";

export interface HoloConfig {
	readonly nativePath: string;
	readonly dbPath: string;
	readonly fastembedDir: string;
	readonly noEmbed: boolean;
	readonly debug: boolean;
}

function expandHome(path: string): string {
	if (path === "~") return homedir();
	if (path.startsWith("~/") || path.startsWith("~\\")) return join(homedir(), path.slice(2));
	return path;
}

function resolvePath(value: string | undefined, fallback: string): string {
	return expandHome(value?.trim() ? value.trim() : fallback);
}

/** Resolve the DLL, store, and embedding cache for one Settings instance. */
export function resolveHoloConfig(settings: Settings, agentDir: string, _cwd?: string): HoloConfig {
	const nativePath = cfgHoloNativePath.get(settings)?.trim() || process.env.HOLO_NATIVE || embeddedHoloPath;
	return {
		nativePath,
		dbPath: resolvePath(cfgHoloDbPath.get(settings), join(agentDir, "memories", "holographic", "memory.db")),
		fastembedDir: resolvePath(cfgHoloFastembedDir.get(settings), join(agentDir, "cache", "fastembed")),
		noEmbed: cfgHoloNoEmbed.get(settings),
		debug: cfgHoloDebug.get(settings),
	};
}
