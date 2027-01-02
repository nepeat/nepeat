jQuery(function () {
    document.querySelectorAll('.rich-block[data-rich]').forEach(function (block) {
        var engine = block.dataset.rich;
        var details = block.querySelector('details');
        var text = details.querySelector('pre').textContent;
        if (!['mermaid', 'graphviz', 'latex', 'chart'].includes(engine) || text.length > 16384) return;

        var frame = document.createElement('iframe');
        frame.title = details.querySelector('summary').textContent.replace(' source', '');
        frame.setAttribute('sandbox', 'allow-scripts');
        frame.height = 0;
        frame.loading = 'lazy';
        frame.src = DOKU_BASE + 'lib/plugins/rich/' + engine + '.html';
        frame.addEventListener('load', function () {
            var channel = new MessageChannel();
            channel.port1.onmessage = function (event) {
                if (!Number.isInteger(event.data) || event.data < 1) {
                    details.querySelector('summary').textContent = frame.title + ' — cannot render';
                    frame.remove();
                    channel.port1.close();
                    return;
                }
                if (!frame.height || frame.height === '0') details.open = false;
                frame.height = Math.min(event.data, 1200);
            };
            frame.contentWindow.postMessage(text, '*', [channel.port2]);
        }, { once: true });
        block.prepend(frame);
    });
});
