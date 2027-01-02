import mermaid from 'mermaid';
import { diagram } from './frame.js';

mermaid.initialize({
    securityLevel: 'stricter',
    linkSchemes: [],
    imageLabels: false,
    htmlLabels: false,
    limits: { maxNodes: 250, maxEdges: 500, maxDepth: 20, maxOutputLength: 2000000 }
});

diagram(async text => (await mermaid.render('diagram', text)).svg);
