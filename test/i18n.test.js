const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const {I18nCatalog} = require("../dist/i18n/catalog");
const {ModuleResolver, parseJsonc} = require("../dist/engine/resolve");
const {scanDocument, CallEvaluator} = require("../dist/i18n/scan");
const {inlineText} = require("../dist/i18n/text");

const PROJECT = path.join(__dirname, "fixtures", "i18n-project");
const I18N_DIR = path.join(PROJECT, "src", "app", "i18n");
const SCAN_OPTIONS = {functions: ["i18n"], components: ["Translate"]};

function createCatalog() {
    const resolver = new ModuleResolver();
    return new I18nCatalog(I18N_DIR, {
        readFile: (file) => {
            try {
                return fs.readFileSync(file, "utf8");
            } catch {
                return undefined;
            }
        },
        resolve: (source, from) => resolver.resolve(source, from),
    });
}

const catalog = createCatalog();

/** Scans `code` as a page of the fixture project and translates every call. */
function translateAll(code, locale = "pt-BR", realm) {
    const fileName = path.join(PROJECT, "src", "app", "pages", "Page.jsx");
    const {calls} = scanDocument(code, fileName, SCAN_OPTIONS);
    const evaluator = new CallEvaluator(calls, catalog, locale, realm, ["i18n"]);
    return calls.map((call) => ({
        call,
        source: code.slice(call.start, call.end),
        ...evaluator.translate(call),
    }));
}

const text = (code, locale, realm) =>
    translateAll(code, locale, realm).map((item) => item.text);

test("discovers locales and realm partials of the i18n folder", () => {
    assert.deepEqual(catalog.locales, ["pt-BR", "en-US"]);
    assert.deepEqual(catalog.realms, ["edusp", "prodesp"]);
});

test("evaluates translation functions with literal options, resolving imports and String.prototype extensions", () => {
    assert.deepEqual(
        text('i18n("exam", {pluralize: true, capitalize: true}); i18n("exam");'),
        ["Provas", "prova"],
    );
    assert.deepEqual(text('i18n("exam", {pluralize: true, capitalize: true})', "en-US"), [
        "Exams",
    ]);
    assert.deepEqual(text('i18n("score.description", {percent: 0.5})'), ["pontuar 50%"]);
});

test("resolves nested translations and file-level constants passed as params", () => {
    const code = `
        const entity = i18n("lesson");
        export const A = () => i18n("entity.add", {capitalize: true, entity: i18n("exam")});
        export const B = () => i18n("entity.add", {entity});
    `;
    const results = translateAll(code).filter((item) => item.key === "entity.add");
    assert.deepEqual(
        results.map((item) => item.text),
        ["Adicionar prova", "adicionar aula"],
    );
});

test("dynamic params become placeholders; dynamic flags fall back to their default", () => {
    const [item] = translateAll(
        'i18n("no.selected", {entity: props.label, male: isMale, capitalize: true})',
    );
    assert.equal(item.text, "Nenhuma {entity}");
    assert.deepEqual(item.placeholders, ["entity"]);
    assert.deepEqual(item.defaulted, ["male"]);
    assert.equal(item.markdown, "Nenhuma `{entity}`");

    const [spread] = translateAll('i18n("entity.add", {...options})');
    assert.equal(spread.text, "adicionar {entity}");
});

test("runtime-dependent lookups and member accesses preview as placeholders", () => {
    assert.deepEqual(text('i18n("question.type", {type: question.type})'), [
        "Questões do tipo {type}",
    ]);
    assert.deepEqual(text('i18n("question.type", {type: "multi"})'), [
        "Questões do tipo Respostas Múltiplas",
    ]);
    assert.deepEqual(text('i18n("secure.title", {type})'), [
        "{type} disponível apenas na Aplicação Segura",
    ]);
    assert.deepEqual(text('i18n("image.error", frame)'), [
        "Mínimo {options.width}x{options.height} pixels",
    ]);
    assert.deepEqual(text('i18n("image.error", {width: 10, height: h})'), [
        "Mínimo 10x{height} pixels",
    ]);
});

test("an object passed to a positional param renders like the app does, with a warning", () => {
    const [item] = translateAll('i18n("entity.create.error", {entity: i18n("lesson")})');
    assert.equal(item.text, "Erro ao criar [object Object]");
    assert.match(item.warnings[0], /positional parameter but received an object/);
    assert.deepEqual(
        translateAll('i18n("entity.create.error", i18n("lesson"))')[0].warnings,
        [],
    );
});

test("markup and JSX translations become plain text inline and markdown in hovers", () => {
    const [markup, jsx] = translateAll(
        '<Translate id="login.title" />; i18n("plagiarism.info", {percent: 60});',
    );
    assert.equal(markup.text, "Ensino com mais possibilidades");
    assert.equal(markup.markdown, "Ensino com **mais possibilidades**");
    assert.equal(jsx.text, "Cobertura de 60%\nExemplo");
    assert.equal(jsx.markdown, "Cobertura de **60%**  \nExemplo");
    assert.equal(inlineText(jsx.text, 60), "Cobertura de 60% ⏎ Exemplo");
    assert.equal(inlineText("a".repeat(20), 10), `${"a".repeat(9)}…`);
});

test("realm partials override keys (including spread from another partial)", () => {
    assert.deepEqual(text('i18n("lesson", {capitalize: true})', "pt-BR", "edusp"), [
        "Aula CMSP",
    ]);
    assert.deepEqual(text('i18n("lesson", {capitalize: true})', "pt-BR", "prodesp"), [
        "Aula CMSP",
    ]);
    assert.deepEqual(catalog.overriddenBy("lesson", "pt-BR"), ["edusp", "prodesp"]);
    const location = catalog.location("lesson", "pt-BR", "prodesp");
    assert.equal(path.basename(location.file), "edusp.js");
    assert.equal(location.line, 5);
});

test("reports missing keys and locales, with definition locations and params", () => {
    const [missing] = translateAll('i18n("does.not.exist")');
    assert.equal(missing.status, "missing");
    assert.equal(catalog.has("room.only_pt", "pt-BR"), true);
    assert.equal(catalog.has("room.only_pt", "en-US"), false);
    const location = catalog.location("exam", "pt-BR");
    assert.equal(path.basename(location.file), "pt-BR.jsx");
    assert.equal(location.line, 6);
    assert.deepEqual(catalog.params("no.selected", "pt-BR"), [
        {name: "entity", defaultValue: '""'},
        {name: "capitalize", defaultValue: "false"},
        {name: "male", defaultValue: "false"},
    ]);
    assert.deepEqual(catalog.params("image.error", "pt-BR"), [
        {name: "options", positional: true},
    ]);
});

test("scanner finds calls, components, member/optional calls and dynamic keys with offsets", () => {
    const code = [
        'const a = i18n("exam", {capitalize: true});',
        'const b = props.i18n("lesson");',
        'const c = i18n?.("lesson");',
        // biome-ignore lint/suspicious/noTemplateCurlyInString: source code sample
        "const d = i18n(`task.${type}.title`);",
        "const e = i18n(key);",
        'const f = <Translate id="login.title" entity={i18n("exam")} />;',
        'const g = i18n("entity.add", {',
        '    entity: i18n("exam"),',
        "});",
    ].join("\n");
    const {calls, fallback} = scanDocument(code, "Page.jsx", SCAN_OPTIONS);
    assert.equal(fallback, false);
    assert.deepEqual(
        calls.map((call) => [
            call.kind,
            call.key ?? call.keyPattern,
            code.slice(call.keyStart, call.keyEnd),
        ]),
        [
            ["call", "exam", '"exam"'],
            ["call", "lesson", '"lesson"'],
            ["call", "lesson", '"lesson"'],
            // biome-ignore lint/suspicious/noTemplateCurlyInString: source code sample
            ["call", "^task\\.(.+?)\\.title$", "`task.${type}.title`"],
            ["component", "login.title", '"login.title"'],
            ["call", "exam", '"exam"'],
            ["call", "entity.add", '"entity.add"'],
            ["call", "exam", '"exam"'],
        ],
    );
    assert.equal(
        code.slice(calls[0].start, calls[0].end),
        'i18n("exam", {capitalize: true})',
    );
    assert.deepEqual(
        scanDocument("const x = translate('a');", "a.js", SCAN_OPTIONS).calls,
        [],
    );
});

test("module resolver understands jsconfig paths (with comments and trailing commas)", () => {
    const resolver = new ModuleResolver();
    const from = path.join(I18N_DIR, "pt-BR.jsx");
    assert.equal(
        resolver.resolve("@/i18n/commons", from),
        path.join(I18N_DIR, "commons.js"),
    );
    assert.equal(
        resolver.resolve("@/utils", from),
        path.join(PROJECT, "src", "app", "utils", "index.js"),
    );
    assert.equal(
        resolver.resolve("./partials/edusp", from),
        path.join(I18N_DIR, "partials", "edusp.js"),
    );
    assert.equal(resolver.resolve("react", from), undefined);
    assert.deepEqual(parseJsonc('{"a": "@/*", /* c */ "b": [1,], // x\n}'), {
        a: "@/*",
        b: [1],
    });
});
