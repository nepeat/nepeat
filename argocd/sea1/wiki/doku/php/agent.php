<?php
define('DOKU_INC', __DIR__ . '/');
require_once DOKU_INC . 'inc/init.php';

function reply(int $status, array $body): never
{
    http_response_code($status);
    header('Content-Type: application/json');
    header('Cache-Control: no-store');
    echo json_encode($body, JSON_THROW_ON_ERROR | JSON_UNESCAPED_UNICODE);
    exit;
}

function tagged(string $text): bool
{
    return str_starts_with($text, "{{tag>ai}}\n");
}

function listing(): array
{
    global $conf;
    $dir = $conf['datadir'];
    $items = [];
    foreach (new RecursiveIteratorIterator(new RecursiveDirectoryIterator($dir)) as $path => $file) {
        if (!$file->isFile() || !str_ends_with($path, '.txt')) continue;
        $id = str_replace('/', ':', utf8_decodeFN(substr($path, strlen($dir) + 1, -4)));
        if (auth_quickaclcheck($id) >= AUTH_READ) $items[] = $id;
    }
    sort($items);
    return $items;
}

if ($_SERVER['REQUEST_METHOD'] !== 'POST' || $_SERVER['REQUEST_URI'] !== '/agent'
    || !str_starts_with($_SERVER['REMOTE_USER'] ?? '', 'agent-')
    || ($USERINFO['grps'] ?? []) !== ['agents']
    || ($_SERVER['CONTENT_TYPE'] ?? '') !== 'application/json') {
    reply(403, ['error' => 'Agent access only']);
}
$req = json_decode(file_get_contents('php://input'), true);
$op = $req['op'] ?? null;
if ($op === 'list') reply(200, ['pages' => listing()]);
if (!in_array($op, ['read', 'create', 'edit', 'delete'], true)) reply(403, ['error' => 'Unsupported operation']);
$ID = $req['id'] ?? null;
if (!is_string($ID) || !$ID || cleanID($ID) !== $ID || strlen($ID) > 240
    || auth_quickaclcheck($ID) < AUTH_READ) {
    reply(400, ['error' => 'Expected a canonical DokuWiki page ID']);
}
$path = wikiFN($ID);
$exists = is_file($path);
$old = $exists ? file_get_contents($path) : '';
if ($old === false) reply(500, ['error' => 'Cannot read page']);
$version = hash('sha256', $old);
if ($op === 'read') {
    if (!$exists) reply(404, ['error' => 'Not found']);
    reply(200, ['text' => $old, 'version' => $version, 'ai' => tagged($old)]);
}
if (in_array(noNS($ID), ['sidebar', 'header', 'footer', 'pageheader', 'pagefooter'], true)) {
    reply(403, ['error' => 'Reserved page']);
}
if ($op === 'create') {
    if ($exists || is_file(metaFN($ID, '.changes'))) reply(409, ['error' => 'Page has history']);
} else {
    if (!$exists || !tagged($old)) reply(403, ['error' => 'Not an ai page']);
    if (($req['version'] ?? null) !== $version) reply(409, ['error' => 'Read the current version first']);
}
if (checklock($ID)) reply(409, ['error' => 'Page locked']);
$text = $op === 'delete' ? '' : ($req['text'] ?? null);
if ($op !== 'delete' && (!is_string($text) || !tagged($text) || str_contains($text, "\0"))) {
    reply(403, ['error' => 'First line must be {{tag>ai}}']);
}
if ($text !== $old) saveWikiText($ID, $text, $op);
clearstatcache();
if ($op === 'delete' ? file_exists($path) : file_get_contents($path) !== $text) {
    reply(500, ['error' => 'Save failed']);
}
reply(200, ['id' => $ID, 'op' => $op, 'version' => hash('sha256', $text)]);
