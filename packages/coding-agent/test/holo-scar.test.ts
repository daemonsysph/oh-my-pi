import { describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { prompt } from "@oh-my-pi/pi-utils";
import btwUserPrompt from "../src/prompts/system/btw-user.md" with { type: "text" };
import namespaceDocs from "../src/prompts/tools/mcp-namespace.md" with { type: "text" };
import { holoBackend } from "../src/holo/backend";
import { getHoloSessionState } from "../src/holo/state";
import { Settings } from "../src/config/settings";

const SCAR_MARKERS = [
	"Every turn before replying",
	"skip both writes",
	"never bypass restrictions",
	"Never store secrets",
	"trust 0.5",
];

describe("HOLO_INSTRUCTIONS per-turn scar bullet", () => {
	it("renders at both task depths with all markers exactly once", async () => {
		const settings = Settings.isolated({ "holo.injectionTokenLimit": 5000 });
		for (const depth of [0, 1]) {
			const text = await holoBackend.buildDeveloperInstructions(".", ".", settings, undefined, depth);
			expect(text).toBeDefined();
			for (const marker of SCAR_MARKERS) expect(text!.includes(marker)).toBe(true);
			expect(text!.split("Every turn before replying").length).toBe(2);
		}
	});
});

describe("prompt template parameter regression (gen:prompts)", () => {
	it("btw-user template renders the working branch", () => {
		const working = prompt.render(btwUserPrompt, { question: "Q", working: true });
		expect(working.includes("The user sent this while you work")).toBe(true);
		const ephemeral = prompt.render(btwUserPrompt, { question: "Q", working: false });
		expect(ephemeral.includes("Ephemeral side question")).toBe(true);
	});

	it("mcp-namespace template renders the groups section", () => {
		const text = prompt.render(namespaceDocs, {
			name: "ns",
			servers: ["srv"],
			methods: [{ name: "m", tool: "t", description: "d", schema: "{}" }],
			groups: [{ name: "g", methods: ["m"] }],
		});
		expect(text.includes("## Groups")).toBe(true);
		expect(text.includes("ns.g")).toBe(true);
		expect(text.includes("): m")).toBe(true);
	});
});

describe("holoBackend.clear runtime path", () => {
	it("clears session state and refreshes the prompt head", async () => {
		const dir = mkdtempSync(path.join(tmpdir(), "holo-scar-test-"));
		const dbPath = path.join(dir, "test.db");
		const settings = Settings.isolated({
			"holo.dbPath": dbPath,
			"holo.fastembedDir": "C:/Users/haxxor/prog/code/daemon-holographic/.fastembed_cache",
			"holo.autoRetain": false,
			"holo.autoRecall": false,
		});
		let refreshCalls = 0;
		const session = {
			sessionId: "holo-scar-test-session",
			subscribe: () => () => {},
			sessionManager: { getCwd: () => dir, getEntries: () => [] },
			proposeHeadRefresh: async () => {
				refreshCalls++;
			},
		};
		try {
			await holoBackend.start({ session, settings, agentDir: dir, cwd: dir, taskDepth: 0 } as never);
			expect(getHoloSessionState(session.sessionId)).toBeDefined();
			await holoBackend.clear(dir, dir, session as never);
			expect(refreshCalls).toBe(1);
			const state = getHoloSessionState(session.sessionId);
			expect(state!.lastRecallSnippet).toBe("");
			expect(state!.hasRecalledForFirstTurn).toBe(true);
		} finally {
			await holoBackend.dispose?.(session as never);
			try {
				rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
			} catch {
				// Native DLL holds the DB handle for process lifetime; temp dir leak is acceptable.
			}
		}
	});
});
