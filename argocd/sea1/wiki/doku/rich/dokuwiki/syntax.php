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
        $body = substr($match, $end + 1, -($end + 2));
        if (!in_array($tag, self::CALLOUTS, true)) return [$tag, trim($body)];

        $registry = $handler->getModeRegistry();
        $exclude = ['rss', 'notoc', 'nocache', 'gfm_quote', 'media', 'table'];
        foreach ($registry->getModes() as $mode) {
            $name = $mode['mode'];
            if (str_starts_with($name, 'plugin_') && $name !== 'plugin_inlinecode') $exclude[] = $name;
        }
        $calls = $registry->withSubParser([ModeRegistry::CATEGORY_BASEONLY], $exclude, function ($parser) use ($body) {
            $parser->getHandler()->reset();
            return $parser->parse(str_contains($body, "\n") ? trim($body, "\r\n") : trim($body));
        });
        return [$tag, trim($body), array_slice($calls, 1, -1)];
    }

    public function render($format, Doku_Renderer $renderer, $data)
    {
        [$tag, $text] = $data;
        if (in_array($tag, self::CALLOUTS, true)) {
            if ($format === 'xhtml') {
                $renderer->doc .= '<aside class="rich-callout rich-' . $tag . '"><strong>' . ucfirst($tag) . '</strong>';
            }
            if (isset($data[2])) $renderer->nest($data[2]);
            else $renderer->cdata($text);
            if ($format === 'xhtml') $renderer->doc .= '</aside>';
            return true;
        }
        if ($format !== 'xhtml') return false;
        if ($tag === 'graph') {
            require_once __DIR__ . '/graph.php';
            $renderer->doc .= RichGraph::html($renderer, $text);
        } else {
            $renderer->doc .= '<div class="rich-block" data-rich="' . $tag . '"><details open><summary>' .
                self::TOOLS[$tag] . ' source</summary><pre>' . hsc($text) . '</pre></details></div>';
        }
        return true;
    }
}
