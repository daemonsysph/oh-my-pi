import { existsSync, mkdirSync, statSync } from "node:fs";
import { dirname } from "node:path";

import type { AgentMessage } from "@oh-my-pi/pi-agent-core";
import { countUserTurns } from "../hindsight/transcript";
import { logger } from "@oh-my-pi/pi-utils";

import type { Settings } from "../config/settings";
import { type RecalledMemory, findPersistedRecall, persistRecall } from "../memory-backend/recall-entry";
import type {
	MemoryBackend,
	MemoryBackendOperationContext,
	MemoryBackendSaveInput,
	MemoryBackendSaveResult,
	MemoryBackendSearchOptions,
	MemoryBackendSearchResult,
	MemoryBackendStartOptions,
	MemoryBackendStatus,
	MemoryPromptPreparation,
} from "../memory-backend/types";
import type { AgentSession } from "../session/agent-session";
import type { SessionManager } from "../session/session-manager";
import { HoloState, getHoloSessionState, setHoloSessionState } from "./state";
import type { HoloConsolidateReport, HoloStats } from "./client";
import { resolveHoloConfig } from "./config";
import { clip, formatRecall, isTrivialPrompt, type HoloHit } from "./format";
import { getHoloNative } from "./native";
import { HOLO_INSTRUCTIONS } from "./prompt";
import { cfgHoloAutoRecall, cfgHoloInjectionTokenLimit, cfgHoloMinTrust, cfgHoloRecallLimit } from "./settings";
import { shortenPath } from "../utils/render-utils";

function tokenCharBudget(settings: Settings): number {
	return Math.max(0, Math.floor(cfgHoloInjectionTokenLimit.get(settings) * 4));
}

function agentMessageText(message: AgentMessage): string {
	if (message.role !== "user" && message.role !== "assistant") return "";
	const content = message.content;
	if (typeof content === "string") return content;
	const parts: string[] = [];
	for (const block of content) {
		if (!block || typeof block !== "object") continue;
		if (!("type" in block) || block.type !== "text") continue;
		if ("text" in block && typeof block.text === "string") parts.push(block.text);
	}
	return parts.join("\n");
}

function stateFor(context: MemoryBackendOperationContext): HoloState | undefined {
	return context.session ? getHoloSessionState(context.session.sessionId) : undefined;
}

function renderStats(stats: HoloStats, dbPath: string): string {
	const categories = Object.entries(stats.by_category)
		.sort(([a], [b]) => a.localeCompare(b))
		.map(([category, count]) => `| ${category} | ${count} |`)
		.join("\n");
	return [
		"# Holographic Memory Stats",
		"",
		"| Facts | Retrievals | Embedding model | Database |",
		"|---:|---:|---|---|",
		`| ${stats.facts} | ${stats.retrievals} | ${stats.embed_model} | ${shortenPath(dbPath)} |`,
		"",
		"## Categories",
		"",
		"| Category | Facts |",
		"|---|---:|",
		categories || "| _none_ | 0 |",
	].join("\n");
}

export const holoBackend: MemoryBackend = {
	id: "holo",

	async start(options: MemoryBackendStartOptions): Promise<void> {
		try {
			const cwd = options.session.sessionManager.getCwd();
			const config = resolveHoloConfig(options.settings, options.agentDir, cwd);
			mkdirSync(dirname(config.dbPath), { recursive: true });
			const native = getHoloNative(config);
			native.ensureOpen(config);
			const state = new HoloState({
				session: options.session,
				settings: options.settings,
				cwd,
				native,
				config,
			});
			setHoloSessionState(options.session.sessionId, state);
			if (options.taskDepth === 0) state.attach();
		} catch (error) {
			logger.warn("Holo: backend startup failed", { error: String(error) });
			setHoloSessionState(options.session.sessionId, undefined);
		}
	},

	dispose(session?: AgentSession): void {
		const id = session?.sessionId;
		if (!id) return;
		getHoloSessionState(id)?.dispose();
		setHoloSessionState(id, undefined);
	},

	async buildDeveloperInstructions(
		agentDir: string,
		cwd: string,
		settings: Settings,
		session?: AgentSession,
		taskDepth?: number,
		sessionManager?: SessionManager,
	): Promise<string> {
		if ((taskDepth ?? 0) > 0) return HOLO_INSTRUCTIONS;
		let snippet = session ? getHoloSessionState(session.sessionId)?.lastRecallSnippet : undefined;
		if (!snippet && sessionManager) {
			const config = resolveHoloConfig(settings, agentDir, cwd);
			snippet = findPersistedRecall(sessionManager, `holo:${config.dbPath}`)?.text;
		}
		const body = snippet ? `${HOLO_INSTRUCTIONS}\n\n${snippet}` : HOLO_INSTRUCTIONS;
		return clip(body, tokenCharBudget(settings));
	},

	async beforeAgentStartPrompt(
		session: AgentSession,
		promptText: string,
		signal?: AbortSignal,
	): Promise<MemoryPromptPreparation | undefined> {
		const state = getHoloSessionState(session.sessionId);
		if (!state) return undefined;
		if (!cfgHoloAutoRecall.get(state.settings) || state.hasRecalledForFirstTurn) return undefined;
		if (signal?.aborted || isTrivialPrompt(promptText)) return undefined;
		const scope = `holo:${state.dbPath}`;
		const persisted = findPersistedRecall(session.sessionManager, scope);
		if (persisted) {
			return {
				context: persisted.text || undefined,
				commit: () => {
					if (signal?.aborted) return false;
					state.hasRecalledForFirstTurn = true;
					state.lastRecallSnippet = persisted.text;
					return true;
				},
			};
		}
		const query = clip(promptText.trim(), 1000);
		let hits: HoloHit[];
		try {
			hits = await state.search(query, {
				limit: cfgHoloRecallLimit.get(state.settings),
				minTrust: cfgHoloMinTrust.get(state.settings),
			});
		} catch (error) {
			logger.warn("Holo: first-turn recall failed", { error: String(error) });
			return {
				commit: () => {
					if (signal?.aborted) return false;
					state.hasRecalledForFirstTurn = true;
					return true;
				},
			};
		}
		const block = formatRecall(query, hits, tokenCharBudget(state.settings));
		const recalled: RecalledMemory[] = hits.map(hit => ({ id: String(hit.id), text: hit.content }));
		return {
			context: block || undefined,
			commit: () => {
				if (signal?.aborted) return false;
				state.hasRecalledForFirstTurn = true;
				state.lastRecallSnippet = block;
				if (block) persistRecall(session.sessionManager, scope, { text: block, memories: recalled, query });
				return true;
			},
		};
	},

	async preCompactionContext(
		messages: AgentMessage[],
		settings: Settings,
		session?: AgentSession,
		_signal?: AbortSignal,
	): Promise<string | undefined> {
		if (!session) return undefined;
		const state = getHoloSessionState(session.sessionId);
		if (!state) return undefined;
		let query: string | undefined;
		for (let index = messages.length - 1; index >= 0; index--) {
			const text = agentMessageText(messages[index]!);
			if (text.trim()) {
				query = clip(text.trim(), 1000);
				break;
			}
		}
		if (!query) return undefined;
		try {
			const hits = await state.search(query, {
				limit: cfgHoloRecallLimit.get(settings),
				minTrust: cfgHoloMinTrust.get(settings),
			});
			return formatRecall(query, hits, tokenCharBudget(settings)) || undefined;
		} catch (error) {
			logger.warn("Holo: pre-compaction recall failed", { error: String(error) });
			return undefined;
		}
	},

	async clear(_agentDir: string, _cwd: string, session?: AgentSession): Promise<void> {
		if (!session) return;
		const state = getHoloSessionState(session.sessionId);
		if (!state) return;
		await state.clearSession();
		await session.refreshBaseSystemPrompt();
	},

	async enqueue(_agentDir: string, _cwd: string, session?: AgentSession): Promise<void> {
		if (!session) return;
		const state = getHoloSessionState(session.sessionId);
		if (!state) return;
		await state.forceRetain();
		const report: HoloConsolidateReport = await state.consolidate();
		logger.info("Holo: consolidation report", {
			duplicates: report.duplicates.length,
			lowTrust: report.low_trust.length,
			zeroRecall: report.zero_recall.length,
		});
	},

	async status(context: MemoryBackendOperationContext): Promise<MemoryBackendStatus> {
		const state = stateFor(context);
		if (!state) {
			return {
				backend: "holo",
				active: false,
				writable: false,
				searchable: false,
				scope: "global",
				message: "Holographic memory is not initialised for this session.",
			};
		}
		try {
			const [ping, stats] = await Promise.all([state.ping(), state.stats()]);
			return {
				backend: "holo",
				active: true,
				writable: true,
				searchable: true,
				scope: "global",
				workingCount: stats.facts,
				database: shortenPath(state.dbPath),
				lastRecall: Boolean(state.lastRecallSnippet),
				message: `Holographic memory (daemon-holographic, v${ping.version}).`,
			};
		} catch (error) {
			return {
				backend: "holo",
				active: false,
				writable: false,
				searchable: false,
				scope: "global",
				database: shortenPath(state.dbPath),
				error: String(error),
			};
		}
	},

	async search(
		context: MemoryBackendOperationContext,
		query: string,
		options?: MemoryBackendSearchOptions,
	): Promise<MemoryBackendSearchResult> {
		const state = stateFor(context);
		if (!state) {
			return { backend: "holo", query, count: 0, items: [], message: "Holographic memory is not initialised." };
		}
		const hits = await state.search(query, { limit: options?.limit ?? 10 });
		return {
			backend: "holo",
			query,
			count: hits.length,
			items: hits.map(hit => ({
				id: String(hit.id),
				content: hit.content,
				source: "holo",
				score: hit.score,
			})),
		};
	},

	async save(context: MemoryBackendOperationContext, input: MemoryBackendSaveInput): Promise<MemoryBackendSaveResult> {
		const state = stateFor(context);
		if (!state) {
			return { backend: "holo", stored: 0, message: "Holographic memory is not initialised." };
		}
		if (!input.content.trim()) {
			return { backend: "holo", stored: 0, message: "Content is empty after sanitisation; nothing stored." };
		}
		try {
			const id = await state.add(input.content, { category: "manual", trust: 1.0, entities: [] });
			return { backend: "holo", stored: 1, ids: [String(id)] };
		} catch (error) {
			return { backend: "holo", stored: 0, message: String(error) };
		}
	},

	async stats(_agentDir: string, _cwd: string, session?: AgentSession): Promise<string | undefined> {
		const state = session ? getHoloSessionState(session.sessionId) : undefined;
		if (!state) return undefined;
		return renderStats(await state.stats(), state.dbPath);
	},

	async diagnose(_agentDir: string, _cwd: string, session?: AgentSession): Promise<string | undefined> {
		const state = session ? getHoloSessionState(session.sessionId) : undefined;
		if (!state) return "Holographic memory is not initialised for this session.";
		const rows: string[] = ["# Holographic Memory Diagnostics", "", "| Check | Value |", "|---|---|"];
		rows.push(`| Native library | \`${state.nativePath}\` |`);
		rows.push(`| Native library present | ${existsSync(state.nativePath) ? "yes" : "no"} |`);
		rows.push(`| Database | \`${shortenPath(state.dbPath)}\` |`);
		if (existsSync(state.dbPath)) {
			rows.push(`| Database size | ${statSync(state.dbPath).size} bytes |`);
		}
		try {
			const stats = await state.stats();
			rows.push(`| Store | open |`);
			rows.push(`| Facts | ${stats.facts} |`);
			rows.push(`| Embedding model | ${stats.embed_model} |`);
		} catch (error) {
			rows.push(`| Store | ${String(error)} |`);
		}
		return rows.join("\n");
	},

	async queuePreview(context: MemoryBackendOperationContext): Promise<string | undefined> {
		const state = stateFor(context);
		if (!state) return undefined;
		const pending = Math.max(
			0,
			countUserTurns(state.session.sessionManager.getEntries()) - state.lastRetainedUserTurn,
		);
		return pending === 0
			? "No pending writes. Completed turns are saved immediately after each agent run."
			: `${pending} completed turn(s) awaiting auto-save.`;
	},
};
