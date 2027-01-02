<?php
if (!defined('DOKU_INC')) die();

use dokuwiki\Menu\Item\Edit;
use dokuwiki\Menu\PageMenu;
use dokuwiki\Menu\UserMenu;
use dokuwiki\Ui\Index;

$detail = defined('DOKU_MEDIADETAIL');
$pageTools = $detail ? [] : (new PageMenu())->getItems();
$home = $conf['start'];
?>
<!doctype html>
<html lang="<?= hsc($conf['lang']) ?>" dir="<?= $lang['direction'] ?>" class="no-js">
<head>
    <meta charset="utf-8">
    <title><?= $detail ? hsc($IMG) : tpl_pagetitle(null, true) ?> · <?= hsc($conf['title']) ?></title>
    <script>
        document.documentElement.dataset.sidebar = 'open';
        try {
            if (localStorage.getItem('wiki.sidebar') === 'closed') document.documentElement.dataset.sidebar = 'closed';
        } catch {}
    </script>
    <?php tpl_metaheaders() ?>
    <?= tpl_favicon(['favicon', 'generic', 'mobile']) ?>
    <meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
    <?php tpl_includeFile('meta.html') ?>
</head>
<body id="dokuwiki__top" class="<?= tpl_classes() ?>">
    <a class="skip" href="#dokuwiki__content">Skip to content</a>
    <aside class="library" id="wiki__sidebar">
        <a class="brand" href="<?= wl($home) ?>">
            <svg viewBox="0 0 24 24" aria-hidden="true" class="icon"><path id="wiki__book" d="M12 6Q8 3 2 5v14q6-2 10 1 4-3 10-1V5q-6-2-10 1v14"/></svg>
            <?= hsc($conf['title']) ?>
        </a>
        <?php tpl_searchform() ?>
        <nav class="destinations" aria-label="Wiki">
            <a href="<?= wl($home) ?>" <?= $ACT === 'show' && $ID === $home ? 'aria-current="page"' : '' ?>>
                <svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="m2 11 10-8 10 8M5 9v12h5v-7h4v7h5V9"/></svg>
                Home
            </a>
            <?php tpl_includeFile('header.html') ?>
            <a href="<?= wl($home, ['do' => 'index']) ?>" <?= $ACT === 'index' ? 'aria-current="page"' : '' ?>>
                <svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M8 3h8l4 4v11H8zM15 3v5h5M4 7v14h12"/></svg>
                All pages
            </a>
            <a href="<?= wl($ID, ['do' => 'media']) ?>" <?= $ACT === 'media' ? 'aria-current="page"' : '' ?>>
                <svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="8" cy="9" r="1.5"/><path d="m5 20 10-10 6 6"/></svg>
                Media
            </a>
            <button popovertarget="find">
                <svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><circle cx="10" cy="10" r="7"/><path d="m15 15 6 6"/></svg>
                Search
            </button>
        </nav>
        <?php if ($ACT !== 'index' && auth_quickaclcheck($ID) >= AUTH_READ): ?>
            <nav class="explorer" aria-label="Pages" data-page="<?= hsc($ID) ?>">
                <?= (new Index())->sitemap() ?>
            </nav>
        <?php endif ?>
    </aside>
    <form id="find" popover role="search" action="<?= wl() ?>">
        <input type="hidden" name="do" value="search">
        <input type="search" name="q" aria-label="Search" placeholder="Search" required>
        <button class="primary">Search</button>
    </form>
    <main id="dokuwiki__content">
        <header class="toolbar">
            <button id="wiki__toggle" aria-controls="wiki__sidebar" aria-expanded="true" aria-label="Hide sidebar">
                <svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><rect x="2" y="4" width="20" height="16" rx="2"/><path d="M9 4v16m7-11-3 3 3 3"/></svg>
            </button>
            <script>
                {
                    const toggle = document.getElementById('wiki__toggle');
                    const state = document.documentElement.dataset;
                    const recent = document.querySelector('.site-recent').cloneNode(true);
                    recent.className = 'quick-recent';
                    recent.removeAttribute('accesskey');
                    toggle.after(recent);
                    const update = () => {
                        const open = state.sidebar === 'open';
                        toggle.setAttribute('aria-expanded', String(open));
                        toggle.title = open ? 'Hide sidebar' : 'Show sidebar';
                        toggle.setAttribute('aria-label', toggle.title);
                    };
                    update();
                    toggle.addEventListener('click', () => {
                        state.sidebar = state.sidebar === 'closed' ? 'open' : 'closed';
                        update();
                        try { localStorage.setItem('wiki.sidebar', state.sidebar); } catch {}
                    });
                }
            </script>
            <a class="compact-brand" href="<?= wl($home) ?>" aria-label="Home">
                <svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><use href="#wiki__book"/></svg>
            </a>
            <a class="path" href="<?= wl($ID) ?>"><?= hsc($detail ? $IMG : $ID) ?></a>
            <?php foreach ($pageTools as $item) {
                if ($item instanceof Edit) echo $item->asHtmlLink('button ');
            } ?>
            <button popovertarget="tools" aria-label="More actions">
                <svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path stroke-width="4" d="M5 12h.01M12 12h.01M19 12h.01"/></svg>
            </button>
            <nav id="tools" popover aria-label="Actions">
                <?php foreach ($pageTools as $item) {
                    if (!$item instanceof Edit) echo $item->asHtmlLink();
                } ?>
                <ul><?= (new UserMenu())->getListItems() ?></ul>
            </nav>
        </header>
        <?php html_msgarea() ?>
        <article class="page group">
            <?php if ($detail): ?>
                <?php if ($ERROR): ?>
                    <?= $AUTH < AUTH_READ ? p_locale_xhtml('denied') : '<h1>' . hsc($ERROR) . '</h1>' ?>
                <?php else: ?>
                    <?php if ($REV) echo p_locale_xhtml('showrev') ?>
                    <h1><?= hsc(tpl_img_getTag('simple.title')) ?></h1>
                    <?php tpl_img(1000, 800); tpl_img_meta() ?>
                    <h2><?= hsc($lang['reference']) ?></h2>
                    <?php $pages = (new \dokuwiki\Search\MetadataSearch())->mediause($IMG) ?>
                    <?php if (!$pages) echo hsc($lang['nothingfound']) ?>
                    <?php foreach ($pages as $id) echo html_wikilink($id) . '<br>' ?>
                    <p><?= hsc($lang['media_acl_warning']) ?></p>
                <?php endif ?>
            <?php else: ?>
                <?php tpl_flush(); tpl_content(); tpl_includeFile('pagefooter.html') ?>
            <?php endif ?>
        </article>
        <?php if (!$detail): ?>
            <footer><?php tpl_pageinfo() ?></footer>
            <?php tpl_indexerWebBug() ?>
        <?php endif ?>
    </main>
</body>
</html>
