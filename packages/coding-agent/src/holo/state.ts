import { basename } from "node:path";

import { logger } from "@oh-my-pi/pi-utils";
import { countUserTurns, extractMessages } from "../hindsight/transcript";
import type { AgentSession, AgentSessionEvent } from "../session/agent-session";
import type { SessionEntry } from "../session/session-entries";
import type { Settings } from "../config/settings";
import { HoloClient } from "./client";
import type { HoloConfig } from "./config";
import { clip } from "./format";
import type { HoloNative } from "./native";
import { cfgHoloAutoRetain, cfgHoloRetainEveryNTurns } from "./settings";

interface ChatMessage {
	role: "user" | "assistant";
	content: string;
}

interface TurnPair {
	user: string;
	assistant: string;
}

function sliceFromUserTurn(messages: readonly ChatMessage[], skip: number): ChatMessage[] {
	if (skip <= 0) return [...messages];
	let seen = 0;
	for (let index = 0; index < messages.length; index++) {
		if (messages[index]!.role !== "user") continue;
		seen++;
		if (seen === skip) return messages.slice(index + 1);
	}
	return [];
}

/** Keep the final assistant text before the next user message. */
function pairTurns(messages: readonly ChatMessage[]): TurnPair[] {
	const pairs: TurnPair[] = [];
	let user: string | undefined;
	let reply = "";
	for (const message of messages) {
		if (message.role === "user") {
			if (user !== undefined && reply.trim()) pairs.push({ user, assistant: reply });
			user = message.content;
			reply = "";
		} else if (user !== undefined && message.content.trim()) {
			reply = message.content;
		}
	}
	if (user !== undefined && reply.trim()) pairs.push({ user, assistant: reply });
	return pairs;
}

function turnContent(prompt: string, reply: string): string {
	return `[omp-turn]\nUser: ${clip(prompt, 2000)}\nAssistant: ${clip(reply, 4000)}`;
}

const SESSION_STATES = new Map<string, HoloState>();

export function getHoloSessionState(sessionId: string): HoloState | undefined {
	return SESSION_STATES.get(sessionId);
}

export function setHoloSessionState(sessionId: string, state: HoloState | undefined): void {
	if (state) SESSION_STATES.set(sessionId, state);
	else SESSION_STATES.delete(sessionId);
}

export interface HoloStateOptions {
	session: AgentSession;
	settings: Settings;
	cwd: string;
	native: HoloNative;
	config: HoloConfig;
}

/** Main-session recall state, retention cursor, and the in-process store facade. */
export class HoloState extends HoloClient {
	readonly session: AgentSession;
	readonly settings: Settings;
	readonly cwd: string;
	lastRecallSnippet = "";
	hasRecalledForFirstTurn = false;
	lastRetainedUserTurn: number;
	#unsubscribe: (() => void) | undefined;

	constructor(options: HoloStateOptions) {
		super(options.native, options.config);
		this.session = options.session;
		this.settings = options.settings;
		this.cwd = options.cwd;
		this.lastRetainedUserTurn = countUserTurns(this.session.sessionManager.getEntries());
	}

	attach(): void {
		this.#unsubscribe?.();
		this.#unsubscribe = this.session.subscribe((event: AgentSessionEvent) => {
			if (event.type !== "agent_end") return;
			void this.maybeRetainOnAgentEnd().catch(error => {
				logger.warn("Holo: turn-end retention failed", { error: String(error) });
			});
		});
	}

	dispose(): void {
		this.#unsubscribe?.();
		this.#unsubscribe = undefined;
	}

	async maybeRetainOnAgentEnd(): Promise<void> {
		if (!cfgHoloAutoRetain.get(this.settings)) return;
		const entries = this.session.sessionManager.getEntries();
		const userTurns = countUserTurns(entries);
		const every = Math.max(1, cfgHoloRetainEveryNTurns.get(this.settings));
		if (userTurns - this.lastRetainedUserTurn < every) return;
		await this.#retainThrough(entries, userTurns);
	}

	async forceRetain(): Promise<void> {
		const entries = this.session.sessionManager.getEntries();
		const userTurns = countUserTurns(entries);
		await this.#retainThrough(entries, userTurns);
	}

	async #retainThrough(entries: readonly SessionEntry[], userTurns: number): Promise<void> {
		const messages = extractMessages(entries) as ChatMessage[];
		const pairs = pairTurns(sliceFromUserTurn(messages, this.lastRetainedUserTurn));
		const entities = [`project:${basename(this.cwd)}`];
		for (const pair of pairs) {
			await this.add(turnContent(pair.user, pair.assistant), {
				category: "turn",
				trust: 0.5,
				entities,
			});
		}
		this.lastRetainedUserTurn = Math.max(this.lastRetainedUserTurn, userTurns);
	}

	async clearSession(): Promise<void> {
		await this.clearStore();
		this.lastRecallSnippet = "";
		this.hasRecalledForFirstTurn = true;
		this.lastRetainedUserTurn = countUserTurns(this.session.sessionManager.getEntries());
	}
}
