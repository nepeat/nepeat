<?php

if (!defined('DOKU_INC')) die();

/** Finds the line and column of the first JSON syntax error, for messages. */
final class RichGraphJsonScan
{
    private int $pos = 0;
    private int $len;
    private int $depth = 0;

    public function __construct(private string $text)
    {
        $this->len = strlen($text);
    }

    public function place(): ?array
    {
        $this->ws();
        if (!$this->value()) return $this->at();
        $this->ws();
        return $this->pos < $this->len ? $this->at() : null;
    }

    private function at(): array
    {
        $before = substr($this->text, 0, $this->pos);
        $line = substr_count($before, "\n") + 1;
        $nl = strrpos($before, "\n");
        $col = $this->pos - ($nl === false ? -1 : $nl) ;
        return [$line, $col];
    }

    private function ws(): void
    {
        while ($this->pos < $this->len && strpos(" \t\r\n", $this->text[$this->pos]) !== false) $this->pos++;
    }

    private function value(): bool
    {
        $this->ws();
        if ($this->pos >= $this->len || $this->depth > 600) return false;
        $c = $this->text[$this->pos];
        if ($c === '{') return $this->object();
        if ($c === '[') return $this->array();
        if ($c === '"') return $this->string();
        if ($c === 't') return $this->literal('true');
        if ($c === 'f') return $this->literal('false');
        if ($c === 'n') return $this->literal('null');
        return $this->number();
    }

    private function literal(string $word): bool
    {
        if (substr($this->text, $this->pos, strlen($word)) !== $word) return false;
        $this->pos += strlen($word);
        return true;
    }

    private function object(): bool
    {
        $this->depth++;
        $this->pos++;
        $this->ws();
        if ($this->pos < $this->len && $this->text[$this->pos] === '}') {
            $this->pos++;
            $this->depth--;
            return true;
        }
        while (true) {
            $this->ws();
            if ($this->pos >= $this->len || $this->text[$this->pos] !== '"') return false;
            if (!$this->string()) return false;
            $this->ws();
            if ($this->pos >= $this->len || $this->text[$this->pos] !== ':') return false;
            $this->pos++;
            if (!$this->value()) return false;
            $this->ws();
            if ($this->pos >= $this->len) return false;
            if ($this->text[$this->pos] === ',') { $this->pos++; continue; }
            if ($this->text[$this->pos] === '}') { $this->pos++; $this->depth--; return true; }
            return false;
        }
    }

    private function array(): bool
    {
        $this->depth++;
        $this->pos++;
        $this->ws();
        if ($this->pos < $this->len && $this->text[$this->pos] === ']') {
            $this->pos++;
            $this->depth--;
            return true;
        }
        while (true) {
            if (!$this->value()) return false;
            $this->ws();
            if ($this->pos >= $this->len) return false;
            if ($this->text[$this->pos] === ',') { $this->pos++; continue; }
            if ($this->text[$this->pos] === ']') { $this->pos++; $this->depth--; return true; }
            return false;
        }
    }

    private function string(): bool
    {
        $this->pos++;
        while ($this->pos < $this->len) {
            $c = $this->text[$this->pos];
            if ($c === '"') { $this->pos++; return true; }
            if ($c === '\\') {
                $this->pos++;
                if ($this->pos >= $this->len) return false;
                $e = $this->text[$this->pos];
                if ($e === 'u') {
                    if ($this->pos + 4 >= $this->len) { $this->pos = $this->len; return false; }
                    if (!preg_match('/^[0-9a-fA-F]{4}$/', substr($this->text, $this->pos + 1, 4))) return false;
                    $this->pos += 5;
                    continue;
                }
                if (strpos('"\\/bfnrt', $e) === false) return false;
                $this->pos++;
                continue;
            }
            if (ord($c) < 0x20) return false;
            $this->pos++;
        }
        return false;
    }

    private function number(): bool
    {
        if (!preg_match('/-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/A', $this->text, $m, 0, $this->pos)) return false;
        $this->pos += strlen($m[0]);
        return true;
    }
}

final class RichGraph
{
    public const LIMITS = [
        'bytes' => 524288,
        'nodes' => 10000,
        'edges' => 50000,
        'id' => 64,
        'label' => 120,
        'edgeLabel' => 80,
        'group' => 40,
        'link' => 2000,
        'details' => 8,
        'detailName' => 40,
        'detailValue' => 300,
        'shownGroups' => 11,
        'tableRows' => 200,
    ];

    private static function chars(string $s): int
    {
        return mb_strlen($s, 'UTF-8');
    }

    private static function clip($value): string
    {
        $text = is_string($value) ? $value : json_encode($value, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
        if ($text === false) $text = '';
        return self::chars($text) > 40 ? mb_substr($text, 0, 40, 'UTF-8') . '…' : $text;
    }

    public static function group(int $n): string
    {
        return number_format($n);
    }

    private static function hasControl(string $s): bool
    {
        return (bool)preg_match('/[\x00-\x1f\x7f]/', $s);
    }

    private static function isList($value): bool
    {
        return is_array($value) && array_is_list($value);
    }

    private static function isObject($value): bool
    {
        return $value instanceof stdClass;
    }

    public static function validLink($href, int $max = 2000): bool
    {
        if (!is_string($href) || $href === '' || strlen($href) > $max || self::hasControl($href) || preg_match('/\s/', $href)) return false;
        if (preg_match('/^https?:\/\//i', $href)) {
            if (!filter_var($href, FILTER_VALIDATE_URL)) return false;
            $parts = parse_url($href);
            if (!is_array($parts) || empty($parts['scheme']) || empty($parts['host'])) return false;
            $scheme = strtolower($parts['scheme']);
            return ($scheme === 'http' || $scheme === 'https') && !isset($parts['user']) && !isset($parts['pass']);
        }
        return (bool)preg_match('/^[a-z0-9_.-]+(?::[a-z0-9_.-]+)*(?:#[a-z0-9_-]+)?$/', $href);
    }

    private static function readId($value, int $limit): ?string
    {
        if (is_int($value)) {
            return abs($value) <= 1e15 ? (string)$value : null;
        }
        if (is_float($value)) {
            if (!is_finite($value) || floor($value) != $value || abs($value) > 1e15) return null;
            return (string)(int)$value;
        }
        if (!is_string($value) || $value === '' || self::chars($value) > $limit || self::hasControl($value)) return null;
        return $value;
    }

    private static function readColor($value): ?string
    {
        return is_string($value) && preg_match('/^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/', $value) ? $value : null;
    }

    private static function readNumber($value, float $low, float $high, bool $lowOpen = false): bool
    {
        if (!is_int($value) && !is_float($value)) return false;
        if (is_float($value) && !is_finite($value)) return false;
        $v = (float)$value;
        if ($lowOpen ? $v <= $low : $v < $low) return false;
        return $v <= $high;
    }

    private static function readText($value, int $max): bool
    {
        return is_string($value) && !self::hasControl($value) && self::chars($value) <= $max;
    }

    /**
     * Parses and validates a graph block. Returns ['errors' => [...]] or
     * ['nodes' => [...], 'edges' => [...], 'groups' => [...], 'directed' => bool].
     */
    public static function parse(string $text): array
    {
        $L = self::LIMITS;
        $errors = [];
        $bytes = strlen($text);
        if ($bytes > $L['bytes']) {
            return ['errors' => [self::group($bytes) . ' bytes; the limit for one block is ' . self::group($L['bytes']) . ' bytes']];
        }
        try {
            $root = json_decode($text, false, 512, JSON_THROW_ON_ERROR);
        } catch (JsonException $e) {
            $place = (new RichGraphJsonScan($text))->place();
            $where = $place ? ' at line ' . $place[0] . ', column ' . $place[1] : '';
            return ['errors' => ['not valid JSON' . $where]];
        }

        $rawNodes = null;
        $rawEdges = null;
        $directedDefault = false;
        if (self::isList($root)) {
            $rawEdges = $root;
        } elseif (self::isObject($root)) {
            $vars = get_object_vars($root);
            foreach ($vars as $key => $value) {
                $key = (string)$key;
                if (!in_array($key, ['nodes', 'edges', 'directed'], true)) $errors[] = 'unknown field "' . self::clip($key) . '"';
            }
            if (property_exists($root, 'directed')) {
                if (is_bool($root->directed)) $directedDefault = $root->directed;
                else $errors[] = '"directed" must be true or false';
            }
            if (property_exists($root, 'nodes')) {
                if (self::isList($root->nodes)) $rawNodes = $root->nodes;
                else $errors[] = '"nodes" must be a list';
            }
            if (property_exists($root, 'edges')) {
                if (self::isList($root->edges)) $rawEdges = $root->edges;
                else $errors[] = '"edges" must be a list';
            }
            if ($rawNodes === null && $rawEdges === null) {
                $errors[] = 'expected an object with "nodes" and "edges", or a list of edges';
            }
        } else {
            $errors[] = 'expected an object with "nodes" and "edges", or a list of edges';
        }
        if ($rawNodes && count($rawNodes) > $L['nodes']) $errors[] = self::group(count($rawNodes)) . ' nodes; the limit is ' . self::group($L['nodes']);
        if ($rawEdges && count($rawEdges) > $L['edges']) $errors[] = self::group(count($rawEdges)) . ' edges; the limit is ' . self::group($L['edges']);
        if ($errors) return ['errors' => $errors];

        $nodes = [];
        $byId = [];
        $nodeKeys = ['id', 'label', 'group', 'size', 'color', 'colour', 'link', 'details'];
        $edgeKeys = ['source', 'target', 'label', 'directed', 'weight', 'color', 'colour'];

        $addNode = function ($raw, int $index) use (&$nodes, &$byId, &$errors, $nodeKeys, $L): void {
            $place = "nodes[$index]";
            if (!self::isObject($raw)) {
                $errors[] = "$place: expected an object with an \"id\"";
                return;
            }
            $id = self::readId($raw->id ?? null, $L['id']);
            if ($id === null) {
                $errors[] = "$place: \"id\" must be a string of 1 to {$L['id']} characters or an integer";
                return;
            }
            $at = "nodes[$index] (id \"" . self::clip($id) . "\")";
            foreach (get_object_vars($raw) as $key => $value) {
                $key = (string)$key;
                if (!in_array($key, $nodeKeys, true)) $errors[] = "$at: unknown field \"" . self::clip($key) . '"';
            }
            if (isset($byId['k' . $id])) {
                $errors[] = "$at: id \"" . self::clip($id) . '" is already used by nodes[' . $byId['k' . $id] . ']';
                return;
            }
            if (count($nodes) >= $L['nodes']) {
                $errors['nodes'] ??= self::group($L['nodes'] + 1) . ' nodes; the limit is ' . self::group($L['nodes']);
                return;
            }
            $node = ['id' => $id, 'label' => $id, 'group' => null, 'size' => null, 'color' => null, 'link' => null, 'details' => [], 'index' => $index];
            $ok = true;
            $vars = get_object_vars($raw);
            if (property_exists($raw, 'label')) {
                if (self::readText($raw->label, $L['label'])) $node['label'] = $raw->label;
                else { $errors[] = "$at: \"label\" must be text of up to {$L['label']} characters"; $ok = false; }
            }
            if (property_exists($raw, 'group')) {
                if (self::readText($raw->group, $L['group']) && self::chars($raw->group) > 0) $node['group'] = $raw->group;
                else { $errors[] = "$at: \"group\" must be text of 1 to {$L['group']} characters"; $ok = false; }
            }
            if (property_exists($raw, 'size')) {
                if (self::readNumber($raw->size, 1, 10)) $node['size'] = (float)$raw->size;
                else { $errors[] = "$at: \"size\" must be a number from 1 to 10"; $ok = false; }
            }
            foreach (['color', 'colour'] as $key) {
                if (property_exists($raw, $key)) {
                    $color = self::readColor($raw->$key);
                    if ($color) $node['color'] = $color;
                    else { $errors[] = "$at: \"$key\" must be a colour like \"#356396\""; $ok = false; }
                }
            }
            if (property_exists($raw, 'link')) {
                if (self::validLink($raw->link, $L['link'])) $node['link'] = $raw->link;
                else { $errors[] = "$at: \"link\" must be an http or https address or a wiki page such as \"ns:page\""; $ok = false; }
            }
            if (property_exists($raw, 'details')) {
                $entries = self::isObject($raw->details) ? get_object_vars($raw->details) : null;
                if ($entries === null || count($entries) > $L['details']) {
                    $errors[] = "$at: \"details\" must be an object of up to {$L['details']} names with text, number or true/false values";
                    $ok = false;
                } else {
                    foreach ($entries as $name => $value) {
                        $name = (string)$name;
                        $entryAt = "$at.details." . self::clip($name);
                        if ($name === '' || self::chars($name) > $L['detailName'] || self::hasControl($name)) {
                            $errors[] = "$entryAt: detail name must be text of 1 to {$L['detailName']} characters";
                            $ok = false;
                        } elseif (is_int($value) || is_float($value)) {
                            if (!is_finite((float)$value)) {
                                $errors[] = "$entryAt: detail value must be text of up to {$L['detailValue']} characters, a number or true/false";
                                $ok = false;
                            } else {
                                $node['details'][] = ['name' => $name, 'value' => is_float($value) && floor($value) == $value && abs($value) < 1e15 ? (string)(int)$value : (string)$value];
                            }
                        } elseif (is_bool($value)) {
                            $node['details'][] = ['name' => $name, 'value' => $value ? 'true' : 'false'];
                        } elseif (self::readText($value, $L['detailValue'])) {
                            $node['details'][] = ['name' => $name, 'value' => $value];
                        } else {
                            $errors[] = "$entryAt: detail value must be text of up to {$L['detailValue']} characters, a number or true/false";
                            $ok = false;
                        }
                    }
                }
            }
            if (!$ok) return;
            $byId['k' . $id] = $index;
            $nodes[] = $node;
        };

        if ($rawNodes) foreach ($rawNodes as $index => $raw) $addNode($raw, $index);

        $edges = [];
        $readEnd = function ($value, int $index, string $field) use (&$errors, $L): ?string {
            $id = self::readId($value, $L['id']);
            if ($id === null) {
                $errors[] = "edges[$index]: \"$field\" must be a node id";
                return null;
            }
            return $id;
        };
        foreach ($rawEdges ?? [] as $index => $raw) {
            $place = "edges[$index]";
            $source = $target = null;
            $label = null;
            $directed = $directedDefault;
            $weight = 1.0;
            $color = null;
            $ok = true;
            if (is_array($raw)) {
                if (count($raw) < 2 || count($raw) > 3) {
                    $errors[] = "$place: expected [source, target], [source, target, label] or an object with \"source\" and \"target\"";
                    continue;
                }
                $source = $readEnd($raw[0] ?? null, $index, 'source');
                $target = $readEnd($raw[1] ?? null, $index, 'target');
                if (count($raw) === 3) {
                    if (self::readText($raw[2], $L['edgeLabel'])) $label = $raw[2];
                    else { $errors[] = "$place: \"label\" must be text of up to {$L['edgeLabel']} characters"; $ok = false; }
                }
            } elseif (self::isObject($raw)) {
                foreach (get_object_vars($raw) as $key => $value) {
                    $key = (string)$key;
                    if (!in_array($key, $edgeKeys, true)) { $errors[] = "$place: unknown field \"" . self::clip($key) . '"'; $ok = false; }
                }
                $source = $readEnd($raw->source ?? null, $index, 'source');
                $target = $readEnd($raw->target ?? null, $index, 'target');
                if (property_exists($raw, 'label')) {
                    if (self::readText($raw->label, $L['edgeLabel'])) $label = $raw->label;
                    else { $errors[] = "$place: \"label\" must be text of up to {$L['edgeLabel']} characters"; $ok = false; }
                }
                if (property_exists($raw, 'directed')) {
                    if (is_bool($raw->directed)) $directed = $raw->directed;
                    else { $errors[] = "$place: \"directed\" must be true or false"; $ok = false; }
                }
                if (property_exists($raw, 'weight')) {
                    if (self::readNumber($raw->weight, 0, 1000, true)) $weight = (float)$raw->weight;
                    else { $errors[] = "$place: \"weight\" must be a number above 0 and at most 1000"; $ok = false; }
                }
                foreach (['color', 'colour'] as $key) {
                    if (property_exists($raw, $key)) {
                        $value = self::readColor($raw->$key);
                        if ($value) $color = $value;
                        else { $errors[] = "$place: \"$key\" must be a colour like \"#356396\""; $ok = false; }
                    }
                }
            } else {
                $errors[] = "$place: expected [source, target], [source, target, label] or an object with \"source\" and \"target\"";
                continue;
            }
            if ($source === null || $target === null) continue;
            if ($rawNodes === null) {
                foreach ([$source, $target] as $id) {
                    if (isset($byId['k' . $id])) continue;
                    if (count($nodes) >= $L['nodes']) {
                        $errors['nodes'] ??= self::group($L['nodes'] + 1) . ' nodes; the limit is ' . self::group($L['nodes']);
                        continue 2;
                    }
                    $byId['k' . $id] = count($nodes);
                    $nodes[] = ['id' => $id, 'label' => $id, 'group' => null, 'size' => null, 'color' => null, 'link' => null, 'details' => [], 'index' => count($nodes)];
                }
            } else {
                foreach ([[$source, 'source'], [$target, 'target']] as [$id, $field]) {
                    if (!isset($byId['k' . $id])) {
                        $errors[] = "$place: $field \"" . self::clip($id) . '" is not in "nodes"';
                        $ok = false;
                    }
                }
            }
            if (!$ok) continue;
            $edges[] = ['source' => $source, 'target' => $target, 'label' => $label, 'directed' => $directed, 'weight' => $weight, 'color' => $color];
        }

        if (!$nodes && !$errors) $errors[] = 'no nodes';
        if ($errors) return ['errors' => $errors];
        return self::finish($nodes, $edges, $directedDefault);
    }

    private static function finish(array $nodes, array $edges, bool $directedDefault): array
    {
        $L = self::LIMITS;
        $groups = [];
        $groupIndex = [];
        foreach ($nodes as $i => $node) {
            if ($node['group'] !== null && !isset($groupIndex['k' . $node['group']])) {
                $groupIndex['k' . $node['group']] = count($groups);
                $groups[] = $node['group'];
            }
        }
        $degree = [];
        foreach ($nodes as $node) $degree['k' . $node['id']] = 0;
        foreach ($edges as $edge) {
            $degree['k' . $edge['source']]++;
            $degree['k' . $edge['target']]++;
        }
        $shown = array_slice($groups, 0, $L['shownGroups']);
        $buckets = $shown;
        if (count($groups) > $L['shownGroups']) $buckets[] = null;
        foreach ($nodes as $i => $node) {
            $nodes[$i]['degree'] = $degree['k' . $node['id']];
            if ($node['group'] === null) $nodes[$i]['bucket'] = -1;
            else {
                $g = $groupIndex['k' . $node['group']];
                $nodes[$i]['bucket'] = $g < $L['shownGroups'] ? $g : count($shown);
            }
            $nodes[$i]['sizePx'] = $node['size'] === null ? min(16, 4 + 2 * sqrt($degree['k' . $node['id']])) : 4 + ($node['size'] - 1) * (16 / 9);
        }
        $counts = array_fill(0, count($buckets), 0);
        foreach ($nodes as $node) if ($node['bucket'] >= 0) $counts[$node['bucket']]++;
        $out = [];
        foreach ($buckets as $index => $name) $out[] = ['name' => $name === null ? 'Other' : $name, 'count' => $counts[$index]];
        return ['nodes' => $nodes, 'edges' => $edges, 'groups' => $out, 'directed' => $directedDefault];
    }

    private static function linkHtml(Doku_Renderer $renderer, string $href, string $label): string
    {
        if (preg_match('/^https?:\/\//i', $href)) {
            $html = $renderer->externallink($href, $label, true);
            return is_string($html) ? $html : hsc($label);
        }
        $html = $renderer->internallink(':' . $href, $label, null, true);
        return is_string($html) ? $html : hsc($label);
    }

    public static function html(Doku_Renderer $renderer, string $text): string
    {
        $result = self::parse($text);
        $source = '<details class="rich-graph-source"' . (isset($result['errors']) ? ' open' : '') . '><summary>Graph source</summary><pre>' . hsc($text) . '</pre></details>';
        if (isset($result['errors'])) {
            $list = '';
            foreach (array_slice($result['errors'], 0, 5) as $error) $list .= '<li>' . hsc($error) . '</li>';
            $more = count($result['errors']) - 5;
            if ($more > 0) $list .= '<li>and ' . $more . ' more</li>';
            return '<div class="rich-block rich-graph rich-graph-invalid"><div class="rich-graph-error" role="alert"><strong>Graph</strong><ul>' . $list . '</ul></div>' . $source . '</div>';
        }
        $nodes = $result['nodes'];
        $edges = $result['edges'];
        $L = self::LIMITS;
        $totalNodes = count($nodes);
        $totalEdges = count($edges);
        $shownNodes = $nodes;
        $nodesCut = false;
        if ($totalNodes > $L['tableRows']) {
            $nodesCut = true;
            usort($shownNodes, fn($a, $b) => $b['degree'] <=> $a['degree'] ?: $a['index'] <=> $b['index']);
            $shownNodes = array_slice($shownNodes, 0, $L['tableRows']);
        }
        $shownEdges = array_slice($edges, 0, $L['tableRows']);
        $edgesCut = $totalEdges > count($shownEdges);

        $nodeTable = '<div class="table"><table><caption>' .
            ($nodesCut ? hsc(self::group($L['tableRows']) . ' of ' . self::group($totalNodes) . ' nodes, by number of links') : hsc(self::group($totalNodes) . ' nodes')) .
            '</caption><thead><tr><th>Node</th><th>Group</th><th>Links</th><th>Details</th><th>Link</th></tr></thead><tbody>';
        foreach ($shownNodes as $node) {
            $name = $node['link'] !== null ? self::linkHtml($renderer, $node['link'], $node['label']) : hsc($node['label']);
            $details = [];
            foreach ($node['details'] as $entry) $details[] = hsc($entry['name'] . ': ' . $entry['value']);
            $nodeTable .= '<tr><td>' . $name . '</td><td>' . hsc($node['group'] ?? '') . '</td><td>' . $node['degree'] . '</td><td>' .
                implode('<br>', $details) . '</td><td>' . ($node['link'] !== null ? hsc($node['link']) : '') . '</td></tr>';
        }
        $nodeTable .= '</tbody></table></div>';

        $labels = [];
        foreach ($nodes as $node) $labels['k' . $node['id']] = $node['label'];
        $edgeTable = '<div class="table"><table><caption>' .
            ($edgesCut ? hsc(self::group(count($shownEdges)) . ' of ' . self::group($totalEdges) . ' edges') : hsc(self::group($totalEdges) . ' edges')) .
            '</caption><thead><tr><th>From</th><th>To</th><th>Direction</th><th>Label</th><th>Weight</th></tr></thead><tbody>';
        foreach ($shownEdges as $edge) {
            $weight = $edge['weight'] == floor($edge['weight']) ? (string)(int)$edge['weight'] : rtrim(rtrim(sprintf('%.6F', $edge['weight']), '0'), '.');
            $edgeTable .= '<tr><td>' . hsc($labels['k' . $edge['source']]) . '</td><td>' . hsc($labels['k' . $edge['target']]) . '</td><td>' .
                ($edge['directed'] ? '→' : '') . '</td><td>' . hsc($edge['label'] ?? '') . '</td><td>' . hsc($weight) . '</td></tr>';
        }
        $edgeTable .= '</tbody></table></div>';

        $summary = 'Graph data: ' . self::group($totalNodes) . ' nodes, ' . self::group($totalEdges) . ' edges';
        return '<div class="rich-block rich-graph" data-rich="graph" data-nodes="' . $totalNodes . '" data-edges="' . $totalEdges . '">' .
            '<p class="rich-graph-fail" hidden></p>' .
            '<details class="rich-graph-data" open><summary>' . hsc($summary) . '</summary>' . $nodeTable . $edgeTable . '</details>' .
            $source . '</div>';
    }
}
