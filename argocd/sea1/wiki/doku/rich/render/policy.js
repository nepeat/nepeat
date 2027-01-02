export function checkDiagram(text) {
    if (/^\s*---|%%\s*\{|<\s*[/!a-z]|\/\/|(?:https?|mailto|data|javascript):/im.test(text) ||
        /\b(?:click|links?|(?:edge|head|tail|label)?(?:href|url)|image|shapefile|stylesheet|imagepath|fontpath)\b[\s=(]/i.test(text)) {
        throw new Error('Use plain labels, without directives, links, HTML or external assets');
    }
}

export function checkSvg(svg) {
    if (svg.length > 2000000 || /<(?:a|foreignObject|script|image)\b|<\?xml-stylesheet|\bhref\s*=\s*["'](?!#)/i.test(svg)) {
        throw new Error('Unsupported diagram output');
    }
}

export function chartData(text) {
    const { type, labels, label, values } = JSON.parse(text);
    if (!['bar', 'line', 'pie'].includes(type) || typeof label !== 'string' ||
        !Array.isArray(labels) || !labels.length || labels.length > 100 ||
        !labels.every(name => typeof name === 'string') ||
        !Array.isArray(values) || values.length !== labels.length || !values.every(Number.isFinite)) {
        throw new Error('Expected a chart type, title, labels and one number per label');
    }
    return { type, labels, label, values };
}
