<?php

use dokuwiki\Extension\SyntaxPlugin;
use dokuwiki\Parsing\Handler;
use dokuwiki\Parsing\ModeRegistry;

if (!defined('DOKU_INC')) die();

class syntax_plugin_inlinecode extends SyntaxPlugin
{
    public function getType() { return ModeRegistry::CATEGORY_FORMATTING; }
    public function getSort() { return 165; }

    public function connectTo($mode)
    {
        if ($mode === 'monospace' || $this->registry->getSyntax() !== 'dw') return;
        $this->Lexer->addSpecialPattern('(?<!`)`[^`\r\n]++`(?!`)', $mode, 'plugin_inlinecode');
    }

    public function handle($match, $state, $pos, Handler $handler)
    {
        $handler->addCall('monospace_open', [], $pos);
        $handler->addCall('unformatted', [substr($match, 1, -1)], $pos + 1);
        $handler->addCall('monospace_close', [], $pos + strlen($match) - 1);
        return false;
    }

    public function render($format, Doku_Renderer $renderer, $data) { return false; }
}
