<?php
use dokuwiki\Extension\ActionPlugin;
use dokuwiki\Extension\Event;
use dokuwiki\Extension\EventHandler;
use dokuwiki\Menu\Item\Recent;

class action_plugin_siterecent extends ActionPlugin
{
    public function register(EventHandler $controller)
    {
        $controller->register_hook('MENU_ITEMS_ASSEMBLY', 'AFTER', $this, 'removeScopedLink');
    }

    public function removeScopedLink(Event $event)
    {
        if ($event->data['view'] !== 'site') return;
        $event->data['items'] = array_filter($event->data['items'], fn($item) => !($item instanceof Recent));
    }
}
