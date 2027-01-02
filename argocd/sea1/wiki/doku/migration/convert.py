"""Offline conversion of a private Wiki.js PostgreSQL archive to native DokuWiki pages."""

import argparse
import os
import re
import subprocess
from collections import Counter, defaultdict
from html.parser import HTMLParser
from pathlib import Path


class MigrationError(Exception):
    pass


def require(condition, reason):
    if not condition:
        raise MigrationError(reason)


def unescape(value):
    if value == r"\N":
        return None
    escapes = {"n": "\n", "r": "\r", "t": "\t", "b": "\b", "f": "\f", "v": "\v", "\\": "\\"}
    return re.sub(r"\\(.)", lambda m: escapes[m[1]], value)


def read_archive(archive):
    require(archive.is_file() and not archive.stat().st_mode & 0o077, "Use an owner-only archive")
    tables = ("pages", "pageHistory", "pageLinks", "assets", "siteAssets", "comments")
    args = ["pg_restore", "--data-only", "--file=-"]
    for table in tables:
        args.extend(["--table", table])
    data = subprocess.run(
        [*args, "--", archive], capture_output=True, check=True
    ).stdout.decode("utf-8")
    result = {}
    lines = iter(data.split("\n"))
    for line in lines:
        if not line.startswith("COPY "):
            continue
        match = re.fullmatch(r'COPY [\w"]+\."?(\w+)"? \((.+)\) FROM stdin;', line)
        require(match and match[1] not in result, "Unexpected COPY header or duplicate table")
        columns = match[2].replace('"', "").split(", ")
        rows = result[match[1]] = []
        for row in lines:
            if row == r"\.":
                break
            rows.append(dict(zip(columns, map(unescape, row.split("\t")), strict=True)))
        else:
            raise MigrationError("Incomplete COPY data")
    require(result.keys() == set(tables) and result["pages"], "Missing Wiki.js tables or pages")
    for table in ("assets", "siteAssets", "comments"):
        require(not result[table], f"Review {table} separately before migration")
    return result


class SourceHTML(HTMLParser):
    def __init__(self, rendered):
        super().__init__()
        self.text = []
        self.links = []
        self.feed(rendered)
        self.close()

    def handle_starttag(self, tag, attrs):
        if tag == "a":
            self.links.append(dict(attrs)["href"])
        elif tag not in ("strong", "code"):
            require(tag in "p h2 h3 h4 h5 ul ol li table thead tbody tr td th".split(),
                    "Unsupported Wiki.js formatting")
            self.text.append(" ")

    def handle_data(self, data):
        self.text.append(data)


def target(href, ids):
    if href.startswith("/"):
        require(href[1:] in ids, "Unresolved internal link")
        return ":" + ids[href[1:]]
    require(re.fullmatch(r"https?://[^\s\[\]|{}]+", href), "Unsupported link target")
    return href


def convert_body(page, ids):
    source = SourceHTML(page["render"])
    text = page["content"].strip()
    require(not re.search(r"''|%%|\{\{|\[\[|~~|__|\\\\|<nowiki>|</nowiki>", text),
            "Review literal DokuWiki markup")
    text = re.sub(r'`([^`\n]+)`|"',
                  lambda m: "''%%" + m[1] + "%%''" if m[1] else '%%"%%', text)
    text = re.sub(r"\[([^\[\]|\n]+)\]\(([^)\n]+)\)",
                  lambda m: "[[" + target(m[2], ids) + "|" + m[1] + "]]", text)
    for href in sorted(set(source.links), key=len, reverse=True):
        if href.startswith(("https://", "http://")) and "[[" + href not in text:
            text = text.replace(href, "[[" + href + "]]")

    lines = []
    for line in text.splitlines():
        heading = re.match(r"^(#{2,5}) (.+)$", line)
        if heading:
            mark = "=" * (7 - len(heading[1]))
            line = f"{mark} {heading[2]} {mark}"
        elif line.startswith(("- ", "* ")):
            line = "  * " + line[2:]
        elif re.match(r"^\d+\. ", line):
            line = "  - " + line.split(". ", 1)[1]
        elif re.fullmatch(r"\|[ |:-]+\|", line):
            require(lines and lines[-1].startswith("|"), "Missing table header")
            lines[-1] = lines[-1].replace("|", "^")
            continue
        lines.append(line)
    body = "\n".join(lines)

    links = []

    def label(match):
        links.append(match[1])
        return match[2] or match[1]

    plain = re.sub(r"\[\[([^]|]+)(?:\|([^]]+))?\]\]", label, body)
    require(links == [target(href, ids) for href in source.links], "Link comparison failed")
    plain = re.sub(r"(?m)^  [*-] |^={2,6} | ={2,6}$", "", plain)
    plain = re.sub(r"(?m)^[|^].*[|^]$", lambda m: re.sub("[|^]", " ", m[0]), plain)
    plain = plain.replace("''%%", "").replace("%%''", "").replace('%%"%%', '"').replace("**", "")
    require(plain.split() == "".join(source.text).split(), "Body comparison failed")
    return body, source.links


def mcp_authored(page, history):
    revisions = [r for r in history if r["via"] == "mcp"]
    if not any(r["action"] == "created" and r["authorId"] == page["creatorId"] for r in revisions):
        return False
    last = max(revisions, key=lambda r: r["versionDate"])
    return (last["content"].rstrip() == page["content"].rstrip()
            and last["title"] == page["title"] and last["path"] == page["path"])


def convert(tables, tag_mcp):
    pages = tables["pages"]
    ids = {}
    history = defaultdict(list)
    for revision in tables["pageHistory"]:
        history[revision["pageId"]].append(revision)
    for page in pages:
        path = page["path"]
        require(re.fullmatch(r"[a-z0-9]+(?:[-_/][a-z0-9]+)*", path), "Unsupported page path")
        ids[path] = "start" if path == "home" else path.replace("/", ":")
    require(len({(p["siteId"], p["locale"]) for p in pages}) == 1, "Multiple sites or locales")
    require(len(set(ids.values())) == len(pages), "Page ID collision")

    files = {}
    internal = Counter()
    external = tagged = 0
    for page in pages:
        require(page["publishState"] == "published" and page["contentType"] == "markdown"
                and page["isBrowsable"] == page["isSearchable"] == "t" and not page["password"]
                and not page["publishStartDate"] and not page["publishEndDate"]
                and page["isTemplate"] == page["isEditLocked"] == "f" and not page["alias"],
                "Review visibility, aliases or non-Markdown pages")
        title = page["title"]
        require(re.fullmatch(r"[\w .:/()-]+", title) and title == title.strip(), "Review title")
        body, links = convert_body(page, ids)
        for href in links:
            if href.startswith("/"):
                internal[page["id"], href[1:]] += 1
            else:
                external += 1
        tags = page["tags"]
        require(re.fullmatch(r"\{(?:[a-z0-9_-]+(?:,[a-z0-9_-]+)*)?\}", tags), "Review tags")
        tags = tags[1:-1].split(",") if tags != "{}" else []
        require("ai" not in tags, "Review reserved ai tag")
        text = f"====== {title} ======\n\n{body}\n"
        if tags:
            text += "\n{{tag>" + " ".join(tags) + "}}\n"
        if tag_mcp and mcp_authored(page, history[page["id"]]):
            text = "{{tag>ai}}\n" + text
            tagged += 1
        files[ids[page["path"]].replace(":", "/") + ".txt"] = text.encode("utf-8")
    require(internal == Counter((r["pageId"], r["targetPath"]) for r in tables["pageLinks"]),
            "Wiki.js link index mismatch")
    print(f"Validated {len(files)} titles and bodies; {internal.total()} internal links, "
          f"{external} external; {tagged} ai-tagged; no attachments or comments")
    return files


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path)
    parser.add_argument("--tag-mcp", action="store_true", help="Grant agents access to reviewed MCP pages")
    action = parser.add_mutually_exclusive_group(required=True)
    action.add_argument("--write", type=Path, help="Create a new private pages directory")
    action.add_argument("--check", type=Path, help="Compare a pages directory with a fresh conversion")
    args = parser.parse_args()
    os.umask(0o077)
    try:
        files = convert(read_archive(args.archive), args.tag_mcp)
        if args.write:
            args.write.mkdir(mode=0o700)
            for name, data in files.items():
                path = args.write / name
                path.parent.mkdir(parents=True, exist_ok=True)
                with path.open("xb") as output:
                    output.write(data)
        root = args.write or args.check
        require({str(p.relative_to(root)) for p in root.rglob("*.txt")} == files.keys(),
                "Page set mismatch")
        require(all((root / name).read_bytes() == data for name, data in files.items()),
                "Page contents differ")
        print("Page files match byte for byte")
    except MigrationError as error:
        parser.exit(1, f"{error}\n")
    except (OSError, subprocess.CalledProcessError, KeyError, TypeError, ValueError, AttributeError, AssertionError):
        parser.exit(1, "Check the archive, pg_restore version, Wiki.js schema and private paths\n")


if __name__ == "__main__":
    main()
