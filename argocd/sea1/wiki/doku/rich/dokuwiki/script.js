jQuery(function () {
    var WIKI_ID = /^[a-z0-9_.-]+(?::[a-z0-9_.-]+)*(?:#[a-z0-9_-]+)?$/;
    var GRAPH_LIMIT = 524288;
    var GRAPH_MAX = 8;

    function validHref(href) {
        if (typeof href !== 'string' || !href.length || href.length > 2000) return null;
        if (/[\u0000-\u001f\u007f]/.test(href) || /\s/.test(href)) return null;
        if (/^https?:\/\//i.test(href)) {
            try {
                var url = new URL(href);
                if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.username || url.password) return null;
                return { kind: 'external', url: url.href };
            } catch (e) {
                return null;
            }
        }
        if (WIKI_ID.test(href)) {
            var hash = '';
            var id = href;
            var at = id.indexOf('#');
            if (at >= 0) {
                hash = '#' + id.slice(at + 1);
                id = id.slice(0, at);
            }
            return { kind: 'wiki', url: DOKU_BASE + 'doku.php?id=' + encodeURIComponent(id) + hash };
        }
        return null;
    }

    function userActive() {
        return !navigator.userActivation || navigator.userActivation.isActive;
    }

    var openTimes = [];
    function openLink(href, block) {
        var target = validHref(href);
        if (!target) return;
        var now = Date.now();
        openTimes = openTimes.filter(function (t) { return now - t < 1000; });
        if (openTimes.length) return;
        openTimes.push(now);
        if (!userActive()) showLinkBar(block, target.url);
        else if (target.kind === 'external') window.open(target.url, '_blank', 'noopener,noreferrer');
        else location.assign(target.url);
    }

    function showLinkBar(block, url) {
        var bar = block.querySelector('.rich-graph-linkbar');
        if (!bar) {
            bar = document.createElement('p');
            bar.className = 'rich-graph-linkbar';
            var link = document.createElement('a');
            link.target = '_blank';
            link.rel = 'noopener noreferrer';
            bar.append(link);
            block.append(bar);
        }
        var a = bar.querySelector('a');
        a.href = url;
        a.textContent = url;
    }

    var FAIL_TEXT = {
        webgl2: 'This browser has no WebGL 2, and the graph is too large to draw without it. The data is in the table below.',
        float: 'This browser\u2019s WebGL 2 lacks EXT_color_buffer_float, and the graph is too large to draw without it. The data is in the table below.',
        input: 'The graph could not be read. The data is in the table below.',
        error: 'The graph could not be drawn. The data is in the table below.'
    };

    var graphs = document.querySelectorAll('.rich-block[data-rich="graph"]');
    var created = 0;

    graphs.forEach(function (block) {
        var source = block.querySelector('.rich-graph-source pre');
        var text = source ? source.textContent : '';
        var data = block.querySelector('.rich-graph-data');
        var fail = block.querySelector('.rich-graph-fail');
        if (!text || text.length > GRAPH_LIMIT || !data) return;
        if (created >= GRAPH_MAX) {
            var more = document.createElement('button');
            more.type = 'button';
            more.className = 'rich-graph-draw';
            more.textContent = 'Draw graph';
            more.addEventListener('click', function () {
                more.remove();
                created++;
                mount(block, text, data, fail);
            }, { once: true });
            block.querySelector('.rich-graph-data').before(more);
            return;
        }
        created++;
        mount(block, text, data, fail);
    });

    function mount(block, text, data, fail) {
        var frame = document.createElement('iframe');
        frame.title = 'Graph: ' + block.dataset.nodes + ' nodes, ' + block.dataset.edges + ' edges';
        frame.setAttribute('sandbox', 'allow-scripts');
        frame.height = 420;
        frame.loading = 'lazy';
        frame.src = DOKU_BASE + 'lib/plugins/rich/graph.html';
        block.prepend(frame);

        var visible = false;
        var fullscreen = false;
        var cssFull = false;
        var settled = false;
        var port = null;

        function setHeight() {
            var height = Math.min(720, Math.max(360, Math.round(window.innerHeight * 0.7)));
            if (block.classList.contains('rich-graph-full')) height = window.innerHeight;
            frame.style.height = height + 'px';
            frame.height = height;
        }

        function send(message) {
            if (port) port.postMessage(message);
        }

        function applyFullscreen() {
            var on = document.fullscreenElement === block || cssFull;
            block.classList.toggle('rich-graph-full', on);
            block.classList.toggle('rich-graph-native', document.fullscreenElement === block);
            document.documentElement.classList.toggle('rich-graph-locked', on && !document.fullscreenElement);
            if (port) port.postMessage({ type: 'fullscreen', on: on });
            setHeight();
        }

        function enterFull() {
            if (!userActive()) return;
            if (block.requestFullscreen) {
                block.requestFullscreen().then(function () {
                    fullscreen = true;
                    applyFullscreen();
                }).catch(function () {
                    cssFull = true;
                    applyFullscreen();
                });
            } else {
                cssFull = true;
                applyFullscreen();
            }
        }

        function leaveFull() {
            if (document.fullscreenElement === block) {
                document.exitFullscreen().catch(function () {});
            }
            cssFull = false;
            fullscreen = false;
            applyFullscreen();
        }

        document.addEventListener('fullscreenchange', function () {
            if (document.fullscreenElement === block) fullscreen = true;
            else if (fullscreen) {
                fullscreen = false;
                cssFull = false;
            }
            applyFullscreen();
        });

        document.addEventListener('keydown', function (event) {
            if (event.key === 'Escape' && (document.fullscreenElement === block || cssFull)) {
                leaveFull();
            }
        });

        frame.addEventListener('load', function () {
            var channel = new MessageChannel();
            port = channel.port1;
            port.onmessage = function (event) {
                var message = event.data;
                if (!message || typeof message !== 'object') return;
                if (message.type === 'ready') {
                    if (!['gpu', 'cpu', 'canvas'].includes(message.mode)) return;
                    var first = !block.dataset.graphMode;
                    block.dataset.graphMode = message.mode;
                    block.querySelector('.rich-graph-note')?.remove();
                    if (message.mode !== 'gpu') {
                        var note = document.createElement('p');
                        note.className = 'rich-graph-note';
                        note.textContent = message.mode === 'cpu' ? 'Simplified drawing: no GPU layout' : 'Simplified drawing: no WebGL 2';
                        block.insertBefore(note, frame);
                    }
                    if (first) data.open = false;
                    setHeight();
                    if (visible) send({ type: 'visible', on: true });
                } else if (message.type === 'fail') {
                    var reason = Object.prototype.hasOwnProperty.call(FAIL_TEXT, message.reason) ? message.reason : 'error';
                    port.close();
                    port = null;
                    leaveFull();
                    frame.remove();
                    data.open = true;
                    fail.hidden = false;
                    fail.textContent = FAIL_TEXT[reason];
                } else if (message.type === 'settled') {
                    if (typeof message.ms === 'number' && isFinite(message.ms)) {
                        block.dataset.graphSettled = String(Math.round(message.ms));
                    }
                    settled = true;
                } else if (message.type === 'open') {
                    openLink(message.href, block);
                } else if (message.type === 'fullscreen') {
                    if (message.on === true) enterFull();
                    else leaveFull();
                }
            };
            setHeight();
            frame.contentWindow.postMessage({ type: 'init', text: text }, '*', [channel.port2]);
        }, { once: true });

        var observer = new IntersectionObserver(function (entries) {
            for (var entry of entries) {
                var now = entry.isIntersecting && entry.intersectionRatio !== 0;
                if (now === visible) continue;
                visible = now;
                if (port) send({ type: 'visible', on: visible });
            }
        }, { threshold: 0.25 });
        observer.observe(frame);

        window.addEventListener('resize', function () {
            if (document.fullscreenElement === block || block.classList.contains('rich-graph-full')) setHeight();
        });
    }

    document.querySelectorAll('.rich-block[data-rich]').forEach(function (block) {
        var engine = block.dataset.rich;
        if (engine === 'graph') return;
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
