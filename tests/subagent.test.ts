import { afterEach, describe, expect, it } from "vitest";
import {
	calls,
	createMockPi,
	createTestSession,
	says,
	when,
	type MockPi,
	type TestSession,
} from "@marcfargas/pi-test-harness";
import * as path from "node:path";

const EXTENSION = path.resolve("index.ts");

describe("subagents extension", () => {
	let t: TestSession | undefined;
	let mockPi: MockPi | undefined;

	afterEach(() => {
		t?.dispose();
		t = undefined;
		mockPi?.uninstall();
		mockPi = undefined;
		delete process.env.PI_SUBAGENT_PI_BIN;
	});

	it("runs a configured subagent through a mocked pi subprocess", async () => {
		mockPi = createMockPi();
		mockPi.install();
		mockPi.onCall({ output: "Scout found index.ts and tools/safe-bash.ts." });

		t = await createTestSession({ extensions: [EXTENSION] });

		await t.run(
			when("Use scout", [
				calls("subagent", {
					agent: "scout",
					task: "Map the extension entry point.",
				}),
				says("Done."),
			]),
		);

		const result = t.events.toolResultsFor("subagent")[0];
		expect(result.isError).toBe(false);
		expect(result.text).toContain("Scout found index.ts");
		expect(result.mocked).toBe(false);
		expect(mockPi.callCount()).toBe(1);
	});

	it("tries later model preferences when an earlier subagent process fails", async () => {
		mockPi = createMockPi();
		mockPi.install();
		mockPi.onCall({
			stderr: "first model failed",
			exitCode: 1,
			jsonl: [
				{
					type: "message_end",
					message: {
						role: "assistant",
						content: [{ type: "text", text: "First model failed." }],
						model: "mock/first",
						usage: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, cost: { total: 0 } },
					},
				},
			],
		});
		mockPi.onCall({
			jsonl: [
				{
					type: "message_end",
					message: {
						role: "assistant",
						content: [{ type: "text", text: "Researcher succeeded on fallback model." }],
						// Simulate pi reporting the process default/current model instead of
						// the requested fallback candidate. The UI should still show the
						// attempted model from the agent's `models` list.
						model: "mock/gpt-5.5",
						usage: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, cost: { total: 0 } },
					},
				},
			],
		});

		t = await createTestSession({
			extensions: [EXTENSION],
			extensionFactories: [
				() => {
					(globalThis as any).__pi_subagents.registerAgent({
						name: "fallback-test",
						description: "Agent with two model preferences for fallback testing",
						tools: [],
						model: "mock/first",
						models: ["mock/first", "mock/second"],
						thinking: "off",
						systemPrompt: "You are used only by tests.",
						filePath: "inline-test-agent.md",
					});
				},
			],
		});

		await t.run(
			when("Run fallback agent", [
				calls("subagent", {
					agent: "fallback-test",
					task: "Exercise model fallback.",
				}),
				says("Done."),
			]),
		);

		const result = t.events.toolResultsFor("subagent")[0];
		expect(result.isError).toBe(false);
		expect(result.text).toContain("Model fallback succeeded with mock/second");
		expect(result.text).toContain("Researcher succeeded on fallback model.");
		expect(mockPi.callCount()).toBe(2);

		const details = result.details as { results: Array<{ model?: string; exitCode: number }> };
		expect(details.results.map((r) => [r.model, r.exitCode])).toEqual([
			["mock/first", 1],
			["mock/second", 0],
		]);

		expect(result.text).toContain("Failed attempts: mock/first (first model failed).");
	});

	it("reports an unknown agent before spawning a subprocess", async () => {
		mockPi = createMockPi();
		mockPi.install();

		t = await createTestSession({ extensions: [EXTENSION], propagateErrors: false });

		await t.run(
			when("Use missing agent", [
				calls("subagent", {
					agent: "missing-agent",
					task: "This should fail before spawning pi.",
				}),
				says("Done."),
			]),
		);

		const result = t.events.toolResultsFor("subagent")[0];
		expect(result.isError).toBe(true);
		expect(result.text).toContain("Unknown agent: missing-agent");
		expect(mockPi.callCount()).toBe(0);
	});
});
