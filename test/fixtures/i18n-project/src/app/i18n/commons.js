if (!String.capitalize) {
    String.prototype.capitalize = function () {
        return this.charAt(0).toUpperCase() + this.slice(1);
    };
}

const pluralize = (_text, plural) => plural;
const capitalize = (text) => `${text}`.capitalize();
const transformers = {pluralize, capitalize};

const pipe = (mutations) => (text) => mutations.reduce((value, mutation) => mutation.fn(value, mutation.params), text);

const parseMutations = (mutation) => {
    const [[action, enable], params = []] = Object.entries(mutation);
    if (!enable) return {fn: (value) => value};
    return {fn: transformers[action], params: params.length ? params[1] : undefined};
};

export const transform = (text, mutations) => {
    if (!mutations?.length) return text;
    return pipe(mutations.map(parseMutations))(text);
};
