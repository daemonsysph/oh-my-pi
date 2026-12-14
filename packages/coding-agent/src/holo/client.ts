import type { ToolSession } from "../tools/registry";
import { resolveHoloConfig, type HoloConfig } from "./config";
import { type HoloHit, redactSecrets } from "./format";
import { HoloNative, getHoloNative } from "./native";

export interface HoloStats {
	facts: number;
	retrievals: number;
	by_category: Record<string, number>;
	embed_model: string;
}

export interface HoloConsolidateReport {
	duplicates: unknown[];
	low_trust: unknown[];
	zero_recall: unknown[];
}

export interface HoloPing {
	version: string;
	db: string;
	embed: string;
	facts: number;
}

export interface HoloAddOptions {
	entities?: string[];
	category?: string;
	trust?: number;
}

/** Stateless tool-facing facade over the in-process store. */
export class HoloClient {
	readonly dbPath: string;
	readonly nativePath: string;
	protected readonly native: HoloNative;
	protected readonly config: HoloConfig;

	constructor(native: HoloNative, config: HoloConfig) {
		this.native = native;
		this.config = config;
		this.dbPath = config.dbPath;
		this.nativePath = config.nativePath;
	}

	protected ensureOpen(): void {
		this.native.ensureOpen(this.config);
	}

	async search(query: string, options?: { limit?: number; minTrust?: number }): Promise<HoloHit[]> {
		this.ensureOpen();
		const result = this.native.request("search", {
			query,
			limit: options?.limit ?? 5,
			...(options?.minTrust === undefined ? {} : { min_trust: options.minTrust }),
		}) as { hits?: HoloHit[] };
		return result.hits ?? [];
	}

	async add(content: string, options: HoloAddOptions = {}): Promise<number> {
		this.ensureOpen();
		const result = this.native.request("add", {
			content: redactSecrets(content),
			entities: options.entities ?? [],
			...(options.category === undefined ? {} : { category: options.category }),
			...(options.trust === undefined ? {} : { trust: options.trust }),
		}) as { id: number };
		return result.id;
	}

	async forget(id: number): Promise<void> {
		this.ensureOpen();
		this.native.request("forget", { id });
	}

	async clearStore(): Promise<void> {
		this.ensureOpen();
		this.native.request("clear");
	}

	async stats(): Promise<HoloStats> {
		this.ensureOpen();
		return this.native.request("stats") as HoloStats;
	}

	async ping(): Promise<HoloPing> {
		this.ensureOpen();
		return this.native.request("ping") as HoloPing;
	}

	async consolidate(): Promise<HoloConsolidateReport> {
		this.ensureOpen();
		return this.native.request("consolidate", {}) as HoloConsolidateReport;
	}
}

/** A one-shot facade for subagents and late tool calls that have no session state. */
export function holoClientFor(session: ToolSession): HoloClient {
	const config = resolveHoloConfig(session.settings, session.settings.getAgentDir(), session.cwd);
	return new HoloClient(getHoloNative(config), config);
}
