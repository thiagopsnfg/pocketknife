import * as fs from "node:fs";
import * as path from "node:path";

const EXTENSIONS = [".js", ".jsx", ".ts", ".tsx", ".mjs", ".cjs"];

interface PathAlias {
    prefix: string;
    suffix: string;
    wildcard: boolean;
    targets: string[];
}

/** Resolves relative imports and `jsconfig`/`tsconfig` path aliases (e.g. `@/i18n/commons`). */
export class ModuleResolver {
    private readonly aliasCache = new Map<string, PathAlias[]>();
    private readonly configDirCache = new Map<string, string | undefined>();

    constructor(private readonly exists: (file: string) => boolean = defaultExists) {}

    resolve(source: string, fromFile: string): string | undefined {
        if (source.startsWith(".") || path.isAbsolute(source)) {
            return this.withExtensions(path.resolve(path.dirname(fromFile), source));
        }
        const configDir = this.configDir(path.dirname(fromFile));
        if (!configDir) return undefined;
        for (const alias of this.aliases(configDir)) {
            const match = matchAlias(alias, source);
            if (match === undefined) continue;
            for (const target of alias.targets) {
                const resolved = this.withExtensions(target.replace("*", match));
                if (resolved) return resolved;
            }
        }
        return undefined;
    }

    clear(): void {
        this.aliasCache.clear();
        this.configDirCache.clear();
    }

    private withExtensions(base: string): string | undefined {
        if (this.exists(base) && EXTENSIONS.includes(path.extname(base))) return base;
        for (const extension of EXTENSIONS) {
            if (this.exists(base + extension)) return base + extension;
        }
        for (const extension of EXTENSIONS) {
            const index = path.join(base, `index${extension}`);
            if (this.exists(index)) return index;
        }
        return undefined;
    }

    private configDir(startDir: string): string | undefined {
        if (this.configDirCache.has(startDir)) return this.configDirCache.get(startDir);
        let dir = startDir;
        let found: string | undefined;
        while (true) {
            if (
                this.exists(path.join(dir, "jsconfig.json")) ||
                this.exists(path.join(dir, "tsconfig.json"))
            ) {
                found = dir;
                break;
            }
            const parent = path.dirname(dir);
            if (parent === dir) break;
            dir = parent;
        }
        this.configDirCache.set(startDir, found);
        return found;
    }

    private aliases(configDir: string): PathAlias[] {
        const cached = this.aliasCache.get(configDir);
        if (cached) return cached;
        const aliases: PathAlias[] = [];
        for (const name of ["jsconfig.json", "tsconfig.json"]) {
            const file = path.join(configDir, name);
            if (!this.exists(file)) continue;
            try {
                const config = parseJsonc(fs.readFileSync(file, "utf8")) as {
                    compilerOptions?: {
                        baseUrl?: string;
                        paths?: Record<string, string[]>;
                    };
                };
                const options = config.compilerOptions ?? {};
                const baseUrl = path.resolve(configDir, options.baseUrl ?? ".");
                for (const [pattern, targets] of Object.entries(options.paths ?? {})) {
                    const star = pattern.indexOf("*");
                    aliases.push({
                        prefix: star === -1 ? pattern : pattern.slice(0, star),
                        suffix: star === -1 ? "" : pattern.slice(star + 1),
                        wildcard: star !== -1,
                        targets: targets.map((target) => path.resolve(baseUrl, target)),
                    });
                }
            } catch {
                // Invalid config: aliases are simply unavailable.
            }
            break;
        }
        // Longest prefixes first, like TypeScript.
        aliases.sort((a, b) => b.prefix.length - a.prefix.length);
        this.aliasCache.set(configDir, aliases);
        return aliases;
    }
}

function matchAlias(alias: PathAlias, source: string): string | undefined {
    if (!alias.wildcard) return source === alias.prefix ? "" : undefined;
    if (!source.startsWith(alias.prefix) || !source.endsWith(alias.suffix))
        return undefined;
    if (source.length < alias.prefix.length + alias.suffix.length) return undefined;
    return source.slice(alias.prefix.length, source.length - alias.suffix.length);
}

function defaultExists(file: string): boolean {
    try {
        return fs.statSync(file).isFile();
    } catch {
        return false;
    }
}

/** Parses JSON with comments and trailing commas (tsconfig/jsconfig flavor). */
export function parseJsonc(text: string): unknown {
    let out = "";
    let inString = false;
    for (let index = 0; index < text.length; index++) {
        const char = text[index];
        const next = text[index + 1];
        if (inString) {
            out += char;
            if (char === "\\") {
                out += next ?? "";
                index++;
            } else if (char === '"') {
                inString = false;
            }
            continue;
        }
        if (char === '"') {
            inString = true;
            out += char;
        } else if (char === "/" && next === "/") {
            while (index < text.length && text[index] !== "\n") index++;
            out += "\n";
        } else if (char === "/" && next === "*") {
            index += 2;
            while (
                index < text.length &&
                !(text[index] === "*" && text[index + 1] === "/")
            )
                index++;
            index++;
        } else {
            out += char;
        }
    }
    return JSON.parse(out.replace(/,(\s*[}\]])/g, "$1"));
}
