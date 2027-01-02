<?php

use dokuwiki\Extension\SyntaxPlugin;
use dokuwiki\Parsing\Handler;
use dokuwiki\Parsing\ModeRegistry;

if (!defined('DOKU_INC')) die();

class syntax_plugin_rich extends SyntaxPlugin
{
    private const TOOLS = ['mermaid' => 'Mermaid', 'graphviz' => 'Graphviz', 'latex' => 'LaTeX', 'chart' => 'Chart', 'graph' => 'Graph'];
    private const CALLOUTS = ['note', 'tip', 'warning'];

    public function getType()
    {
        return ModeRegistry::CATEGORY_PROTECTED;
    }

    public function getPType()
    {
        return 'block';
    }

    public function getSort()
    {
        return 195;
    }

    public function connectTo($mode)
    {
        foreach (array_merge(array_keys(self::TOOLS), self::CALLOUTS) as $tag) {
            $this->Lexer->addSpecialPattern("<$tag>.*?</$tag>", $mode, 'plugin_rich');
        }
    }

    public function handle($match, $state, $pos, Handler $handler)
    {
        $end = strpos($match, '>');
        $tag = strtolower(substr($match, 1, $end - 1));
        return [$tag, trim(substr($match, $end + 1, -($end + 2)))];
    }

    public function render($format, Doku_Renderer $renderer, $data)
    {
        if ($format !== 'xhtml') return false;
        [$tag, $text] = $data;
        $source = hsc($text);
        if (in_array($tag, self::CALLOUTS, true)) {
            $renderer->doc .= '<aside class="rich-callout rich-' . $tag . '"><strong>' .
                ucfirst($tag) . '</strong>' . $source . '</aside>';
        } elseif ($tag === 'graph') {
            require_once __DIR__ . '/graph.php';
            $renderer->doc .= RichGraph::html($renderer, $text);
        } else {
            $renderer->doc .= '<div class="rich-block" data-rich="' . $tag . '"><details open><summary>' .
                self::TOOLS[$tag] . ' source</summary><pre>' . $source . '</pre></details></div>';
        }
        return true;
    }
}
