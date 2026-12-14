import { CString, FFIType, dlopen, type FFIFunction, type Library, type Pointer } from "bun:ffi";

import type { HoloConfig } from "./config";

const HOLO_SYMBOLS = {
	holo_open: { args: [FFIType.cstring], returns: FFIType.ptr },
	holo_request: { args: [FFIType.cstring], returns: FFIType.ptr },
	holo_close: { returns: FFIType.ptr },
	holo_version: { returns: FFIType.ptr },
	holo_free: { args: [FFIType.ptr], returns: FFIType.void },
} as const satisfies Record<string, FFIFunction>;

type HoloLibrary = Library<typeof HOLO_SYMBOLS>;

interface RpcResponse {
	id: unknown;
	ok: boolean;
	result?: unknown;
	error?: string;
}

/** Thin synchronous wrapper over daemon_holographic.dll. */
export class HoloNative {
	readonly path: string;
	#lib: HoloLibrary | undefined;
	#openKey: string | undefined;
	#nextId = 1;

	constructor(path: string) {
		this.path = path;
	}

	#load(): HoloLibrary {
		if (this.#lib) return this.#lib;
		try {
			this.#lib = dlopen(this.path, HOLO_SYMBOLS);
		} catch (error) {
			throw new Error(
				`Holographic native library not found at ${this.path}. Build it with: cargo build --release (daemon-holographic). ${String(error)}`,
				{ cause: error },
			);
		}
		return this.#lib;
	}

	#read(pointer: Pointer | bigint | null): string {
		if (!pointer) throw new Error("Holographic native library returned a null pointer.");
		const text = new CString(pointer).toString();
		this.#load().symbols.holo_free(pointer);
		return text;
	}

	/** Queue an open when the resolved config changes; does not wait for the model load. */
	ensureOpen(config: HoloConfig): void {
		const key = JSON.stringify({
			db: config.dbPath,
			fastembedDir: config.fastembedDir,
			noEmbed: config.noEmbed,
		});
		if (this.#openKey === key) return;
		const lib = this.#load();
		const response = this.#read(
			lib.symbols.holo_open(
				JSON.stringify({ db: config.dbPath, fastembedDir: config.fastembedDir, noEmbed: config.noEmbed }),
			),
		);
		const parsed = JSON.parse(response) as RpcResponse;
		if (!parsed.ok) throw new Error(parsed.error ?? "Holographic open failed.");
		this.#openKey = key;
	}

	request(op: string, args: Record<string, unknown> = {}): unknown {
		const lib = this.#load();
		const id = this.#nextId++;
		const response = this.#read(lib.symbols.holo_request(JSON.stringify({ id, op, ...args })));
		const parsed = JSON.parse(response) as RpcResponse;
		if (!parsed.ok) {
			if (parsed.error?.startsWith("open failed")) this.#openKey = undefined;
			throw new Error(parsed.error ?? `Holographic ${op} failed.`);
		}
		return parsed.result;
	}

	close(): void {
		const lib = this.#load();
		this.#read(lib.symbols.holo_close());
		this.#openKey = undefined;
	}

	version(): string {
		const lib = this.#load();
		const parsed = JSON.parse(this.#read(lib.symbols.holo_version())) as { version?: string };
		return parsed.version ?? "unknown";
	}
}

let current: HoloNative | undefined;
let currentPath: string | undefined;

/** One loaded DLL per process; a nativePath change loads a new library. */
export function getHoloNative(config: HoloConfig): HoloNative {
	if (!current || currentPath !== config.nativePath) {
		current = new HoloNative(config.nativePath);
		currentPath = config.nativePath;
	}
	return current;
}
