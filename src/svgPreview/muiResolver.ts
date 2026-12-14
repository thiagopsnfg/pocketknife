import * as fs from "node:fs";
import * as path from "node:path";

const CANDIDATES = (icon: string) => [
    `${icon}.mjs`,
    path.join("esm", `${icon}.js`),
    `${icon}.js`,
];

/** Resolves `@mui/icons-material` icon modules from the closest `node_modules`, with caching. */
export class MuiIconResolver {
    private readonly packageDirs = new Map<string, string | undefined>();
    private readonly sources = new Map<string, string | undefined>();

    resolve(fromFile: string, icon: string): string | undefined {
        if (!/^[A-Z][A-Za-z0-9]*$/.test(icon)) return undefined;
        const packageDir = this.packageDir(path.dirname(fromFile));
        if (!packageDir) return undefined;
        const key = path.join(packageDir, icon);
        if (this.sources.has(key)) return this.sources.get(key);
        let source: string | undefined;
        for (const candidate of CANDIDATES(icon)) {
            try {
                source = fs.readFileSync(path.join(packageDir, candidate), "utf8");
                break;
            } catch {
                // Try the next layout (MUI v5 uses esm/, v6+ ships .mjs files).
            }
        }
        this.sources.set(key, source);
        return source;
    }

    clear(): void {
        this.packageDirs.clear();
        this.sources.clear();
    }

    private packageDir(startDir: string): string | undefined {
        if (this.packageDirs.has(startDir)) return this.packageDirs.get(startDir);
        let dir = startDir;
        let found: string | undefined;
        while (true) {
            const candidate = path.join(dir, "node_modules", "@mui", "icons-material");
            if (fs.existsSync(candidate)) {
                found = candidate;
                break;
            }
            const parent = path.dirname(dir);
            if (parent === dir) break;
            dir = parent;
        }
        this.packageDirs.set(startDir, found);
        return found;
    }
}
