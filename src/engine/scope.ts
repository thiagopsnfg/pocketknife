import {UNKNOWN} from "./values";

interface Binding {
    value: unknown;
    lazy?: () => unknown;
    resolving?: boolean;
}

export class Scope {
    private readonly vars = new Map<string, Binding>();

    constructor(public readonly parent?: Scope) {}

    declare(name: string, value: unknown): void {
        this.vars.set(name, {value});
    }

    /** Declares a binding evaluated on first access (used for module-level declarations). */
    declareLazy(name: string, lazy: () => unknown): void {
        this.vars.set(name, {value: undefined, lazy});
    }

    has(name: string): boolean {
        return this.find(name) !== undefined;
    }

    lookup(name: string): unknown {
        const binding = this.find(name);
        if (!binding) return undefined;
        if (binding.lazy) {
            if (binding.resolving) return UNKNOWN;
            binding.resolving = true;
            try {
                binding.value = binding.lazy();
            } catch {
                binding.value = UNKNOWN;
            } finally {
                binding.lazy = undefined;
                binding.resolving = false;
            }
        }
        return binding.value;
    }

    assign(name: string, value: unknown): void {
        const binding = this.find(name);
        if (binding) {
            binding.lazy = undefined;
            binding.value = value;
        } else {
            this.declare(name, value);
        }
    }

    private find(name: string): Binding | undefined {
        let scope: Scope | undefined = this;
        while (scope) {
            const binding = scope.vars.get(name);
            if (binding) return binding;
            scope = scope.parent;
        }
        return undefined;
    }
}
