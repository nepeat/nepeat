<?php
use dokuwiki\Extension\SyntaxPlugin;
use dokuwiki\Parsing\Handler;

class syntax_plugin_pagetag extends SyntaxPlugin
{
    public function getType() { return 'substition'; }
    public function getSort() { return 30; }
    public function connectTo($mode)
    {
        $this->Lexer->addSpecialPattern('\{\{tag>[a-z0-9_-]+(?: [a-z0-9_-]+)*\}\}', $mode, 'plugin_pagetag');
    }

    public function handle($match, $state, $pos, Handler $handler)
    {
        return explode(' ', substr($match, 6, -2));
    }

    public function render($format, Doku_Renderer $renderer, $data)
    {
        if ($format === 'metadata') {
            $renderer->meta['subject'] = array_unique(array_merge($renderer->meta['subject'] ?? [], $data));
            return true;
        }
        if ($format !== 'xhtml') return false;
        foreach ($data as $tag) {
            $renderer->doc .= '<span class="page-tag">#' . hsc($tag) . '</span> ';
        }
        return true;
    }
}
