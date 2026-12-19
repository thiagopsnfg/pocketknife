// @ts-check
(() => {
    // biome-ignore lint/correctness/noUndeclaredVariables: provided by the VS Code webview runtime
    const vscode = acquireVsCodeApi();

    const KIND_LABELS = {
        createSvgIcon: "createSvgIcon",
        SvgIcon: "SvgIcon",
        svg: "<svg>",
        dom: "DOM builder",
        mui: "MUI icon",
        file: "SVG file",
    };
    const BACKGROUND_COLORS = {light: "#1f2328", dark: "#f3f3f3"};
    const SAFE_COLOR = /^[#\w\s(),.%-]+$/;

    const saved = vscode.getState() || {};
    const state = {
        size: saved.size || 0,
        background: saved.background || "theme",
        color: saved.color || "",
        filter: "",
        /** "file" or "folder" (every icon of the folder, side by side); set by the extension. */
        scope: "file",
        emptyMessage: "",
        icons: [],
        overrides: {},
    };

    const grid = byId("grid");
    const empty = byId("empty");
    const banner = byId("banner");
    const sizeInput = /** @type {HTMLInputElement} */ (byId("size"));
    const sizeValue = byId("size-value");
    const colorInput = /** @type {HTMLInputElement} */ (byId("color"));
    const filterInput = /** @type {HTMLInputElement} */ (byId("filter"));

    function byId(id) {
        const element = document.getElementById(id);
        if (!element) throw new Error(`Missing #${id}`);
        return element;
    }

    function persist() {
        vscode.setState({
            size: state.size,
            background: state.background,
            color: state.color,
        });
    }

    function el(tag, className, text) {
        const element = document.createElement(tag);
        if (className) element.className = className;
        if (text !== undefined) element.textContent = text;
        return element;
    }

    function themeForeground() {
        const value = getComputedStyle(document.body)
            .getPropertyValue("--vscode-editor-foreground")
            .trim();
        return value || "#cccccc";
    }

    function previewColor(icon) {
        const candidate =
            state.color ||
            icon.color ||
            (state.background === "light" || state.background === "dark"
                ? BACKGROUND_COLORS[state.background]
                : themeForeground());
        return SAFE_COLOR.test(candidate) ? candidate : themeForeground();
    }

    function toDataUri(icon) {
        const markup = icon.svg.replace(/^<svg\b/, `<svg color="${previewColor(icon)}"`);
        return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(markup)}`;
    }

    function viewBoxLabel(svg) {
        const match = /viewBox="([^"]+)"/.exec(svg);
        if (!match) return "";
        const parts = match[1]
            .trim()
            .split(/[\s,]+/)
            .map(Number);
        return parts.length === 4 && parts.every(Number.isFinite)
            ? `${parts[2]}×${parts[3]}`
            : "";
    }

    // ------------------------------------------------------------------- toolbar

    function applyToolbar() {
        sizeInput.value = String(state.size);
        sizeValue.textContent = `${state.size}px`;
        document.documentElement.style.setProperty("--icon-size", `${state.size}px`);
        for (const button of document.querySelectorAll("[data-bg]")) {
            button.classList.toggle(
                "active",
                button.getAttribute("data-bg") === state.background,
            );
        }
        for (const button of document.querySelectorAll("[data-scope]")) {
            button.classList.toggle(
                "active",
                button.getAttribute("data-scope") === state.scope,
            );
        }
        colorInput.value = /^#[0-9a-f]{6}$/i.test(state.color) ? state.color : "#888888";
        colorInput.classList.toggle("unset", !state.color);
    }

    sizeInput.addEventListener("input", () => {
        state.size = Number(sizeInput.value);
        persist();
        applyToolbar();
    });
    for (const button of document.querySelectorAll("[data-bg]")) {
        button.addEventListener("click", () => {
            state.background = button.getAttribute("data-bg") || "theme";
            persist();
            applyToolbar();
            render();
        });
    }
    for (const button of document.querySelectorAll("[data-scope]")) {
        button.addEventListener("click", () => {
            const scope = button.getAttribute("data-scope") || "file";
            if (scope === state.scope) return;
            state.scope = scope;
            applyToolbar();
            vscode.postMessage({type: "setScope", scope});
        });
    }
    colorInput.addEventListener("input", () => {
        state.color = colorInput.value;
        persist();
        applyToolbar();
        refreshImages();
    });
    byId("color-reset").addEventListener("click", () => {
        state.color = "";
        persist();
        applyToolbar();
        refreshImages();
    });
    filterInput.addEventListener("input", () => {
        state.filter = filterInput.value.trim().toLowerCase();
        render();
    });

    // -------------------------------------------------------------------- render

    function refreshImages() {
        for (const image of grid.querySelectorAll("img[data-index]")) {
            const icon = state.icons[Number(image.getAttribute("data-index"))];
            if (icon?.svg) /** @type {HTMLImageElement} */ (image).src = toDataUri(icon);
        }
    }

    function matchesFilter(icon) {
        if (!state.filter) return true;
        return (
            icon.name.toLowerCase().includes(state.filter) ||
            Boolean(icon.file?.toLowerCase().includes(state.filter))
        );
    }

    function render() {
        grid.replaceChildren();
        const compact = state.scope === "folder";
        grid.classList.toggle("compact", compact);
        const visible = state.icons
            .map((icon, index) => ({icon, index}))
            .filter(({icon}) => matchesFilter(icon));
        filterInput.hidden = state.icons.length < 6;
        empty.hidden = visible.length > 0;
        if (!visible.length) {
            empty.textContent = state.icons.length
                ? "No icons match the filter."
                : state.emptyMessage || "No SVG icons were found in this file.";
        }
        for (const {icon, index} of visible)
            grid.append(compact ? tile(icon, index) : card(icon, index));
    }

    function previewImage(icon, index) {
        const image = el("img");
        image.alt = icon.name;
        image.setAttribute("data-index", String(index));
        image.src = toDataUri(icon);
        return image;
    }

    /** Compact cell of the folder view: the icon and its name; click opens its file. */
    function tile(icon, index) {
        const problems = icon.error ? [icon.error] : icon.warnings;
        const classes = ["tile"];
        if (icon.error) classes.push("has-error");
        else if (icon.warnings.length) classes.push("has-warning");
        const article = el("article", classes.join(" "));
        article.title = [`${icon.name} — ${icon.file}:${icon.line}`, ...problems].join(
            "\n",
        );

        const preview = el("button", `preview bg-${state.background}`);
        preview.type = "button";
        preview.setAttribute("aria-label", `${icon.name}, open ${icon.file}`);
        preview.addEventListener("click", () => reveal(icon));
        preview.append(
            icon.svg ? previewImage(icon, index) : el("span", "error-glyph", "!"),
        );
        article.append(preview, el("span", "tile-name", icon.name));
        return article;
    }

    function card(icon, index) {
        const article = el("article", `card${icon.error ? " has-error" : ""}`);

        const preview = el("button", `preview bg-${state.background}`);
        preview.type = "button";
        preview.title = `Go to line ${icon.line}`;
        preview.addEventListener("click", () => reveal(icon));
        if (icon.svg) {
            preview.append(previewImage(icon, index));
        } else {
            preview.append(el("span", "error-glyph", "!"));
        }
        article.append(preview);

        const header = el("div", "meta");
        const name = el("button", "name", icon.name);
        name.type = "button";
        name.title = `${icon.name} — go to line ${icon.line}`;
        name.addEventListener("click", () => reveal(icon));
        header.append(
            name,
            el("span", `badge kind-${icon.kind}`, KIND_LABELS[icon.kind] || icon.kind),
        );
        article.append(header);

        const details = [`L${icon.line}`];
        const size = icon.svg ? viewBoxLabel(icon.svg) : "";
        if (size) details.push(size);
        if (icon.source) details.push(icon.source);
        article.append(el("div", "details", details.join(" · ")));

        if (icon.error) article.append(el("div", "message error", icon.error));
        for (const warning of icon.warnings)
            article.append(el("div", "message warning", warning));

        if (icon.controls.length) article.append(controls(icon));

        if (icon.svg) {
            const actions = el("div", "actions");
            actions.append(
                action("Copy SVG", () => copy(icon.svg, "SVG")),
                action("Copy name", () => copy(icon.name, "Icon name")),
            );
            article.append(actions);
        }
        return article;
    }

    function action(label, onClick) {
        const button = el("button", "action", label);
        button.type = "button";
        button.addEventListener("click", onClick);
        return button;
    }

    function controls(icon) {
        const container = el("div", "props");
        const overrides = state.overrides[icon.id] || {};
        for (const control of icon.controls) {
            const value = Object.hasOwn(overrides, control.name)
                ? overrides[control.name]
                : control.defaultValue;
            const row = el("label", "prop");
            row.append(el("span", "prop-name", control.name));
            row.append(controlInput(icon, control, value));
            container.append(row);
        }
        if (Object.keys(overrides).length) {
            const reset = el("button", "link", "Reset props");
            reset.type = "button";
            reset.addEventListener("click", () =>
                vscode.postMessage({type: "resetProps", id: icon.id}),
            );
            container.append(reset);
        }
        return container;
    }

    function controlInput(icon, control, value) {
        const send = (next) =>
            vscode.postMessage({
                type: "setProp",
                id: icon.id,
                name: control.name,
                value: next,
            });
        if (control.type === "boolean") {
            const input = el("input");
            input.type = "checkbox";
            input.checked = Boolean(value);
            input.addEventListener("change", () => send(input.checked));
            return input;
        }
        if (control.type === "number") {
            const input = el("input", "text");
            input.type = "number";
            input.value = String(value);
            input.addEventListener("change", () => send(Number(input.value)));
            return input;
        }
        const wrapper = el("span", "prop-input");
        const input = el("input", "text");
        input.type = "text";
        input.value = String(value);
        input.addEventListener("change", () => send(input.value));
        if (control.type === "color") {
            const picker = el("input", "swatch");
            picker.type = "color";
            picker.value = /^#[0-9a-f]{6}$/i.test(String(value))
                ? String(value)
                : "#000000";
            picker.addEventListener("change", () => {
                input.value = picker.value;
                send(picker.value);
            });
            wrapper.append(picker);
        }
        wrapper.append(input);
        return wrapper;
    }

    function reveal(icon) {
        vscode.postMessage({
            type: "reveal",
            line: icon.line,
            column: icon.column,
            file: icon.filePath,
        });
    }

    function copy(text, label) {
        vscode.postMessage({type: "copy", text, label});
    }

    // ------------------------------------------------------------------ messages

    window.addEventListener("message", (event) => {
        const message = event.data;
        if (message.type === "init") {
            if (!state.size) state.size = message.defaultSize || 64;
            applyToolbar();
            return;
        }
        if (message.type !== "render") return;
        state.icons = message.icons || [];
        state.overrides = message.overrides || {};
        state.scope = message.scope || "file";
        state.emptyMessage = message.emptyMessage || "";
        applyToolbar();
        byId("file-name").textContent = message.fileName;
        const count = `${state.icons.length} icon${state.icons.length === 1 ? "" : "s"}`;
        byId("file-path").textContent = message.relativePath
            ? `${message.relativePath} · ${count}`
            : "";
        if (message.error) {
            banner.hidden = false;
            banner.textContent = message.stale
                ? `${message.error} — showing the last valid render.`
                : message.error;
        } else {
            banner.hidden = true;
        }
        render();
    });

    applyToolbar();
    vscode.postMessage({type: "ready"});
})();
