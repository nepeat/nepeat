"""The steps of a run. Each can stop anywhere and be started again."""

import csv
import hashlib
import json
import multiprocessing
import os
import random
import re
import shutil
import signal
import sqlite3
import subprocess
import sys
import time
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import date, timedelta
from pathlib import Path

from . import judge, mbox, sonnet
from .ledger import OUTCOMES, document_path, dumps, home
from .mail import domain, parse
from .render import render

BATCH_MESSAGES = 400
BATCH_BYTES = 128 << 20
SECONDS = 60
# Characters from the start and the end of a message, in the ledger and in a question to Claude.
KEPT = (4000, 2000)
ASKED = (2500, 1200)
FREE = 5 << 30


def say(text: str) -> None:
    print(text, file=sys.stderr, flush=True)


def space() -> None:
    if shutil.disk_usage(home()).free < FREE:
        raise SystemExit("Less than 5 GB is free. Stopped.")


def source(db: sqlite3.Connection, dump: str, found: mbox.Source) -> sqlite3.Row:
    path = str(found.path)
    db.execute(
        "INSERT OR IGNORE INTO sources (dump, path, member, size, mtime) VALUES (?, ?, ?, ?, ?)",
        (dump, path, found.member, found.size, found.mtime),
    )
    row = db.execute("SELECT * FROM sources WHERE path = ? AND member = ?", (path, found.member)).fetchone()
    if (row["size"], row["mtime"]) != (found.size, found.mtime) or row["dump"] != dump:
        raise SystemExit("A dump changed since it was first read. Start a new ledger for it.")
    return row


def count(db: sqlite3.Connection, dump: str, paths: list[Path]) -> None:
    """Count the messages without looking into them."""
    for found in mbox.sources(paths):
        row = source(db, dump, found)
        if row["counted"] is None:
            total = stray = 0
            for raw in mbox.messages(found.file):
                total += raw.offset >= 0
                stray += raw.length if raw.offset < 0 else 0
            with db:
                db.execute(
                    "UPDATE sources SET counted = ?, stray = ? WHERE id = ?", (total, stray, row["id"])
                )
        say(f"{dump}: counted one mbox")


def trim(text: str, head: int, tail: int) -> str:
    return text if len(text) <= head + tail else f"{text[:head]}\n[...]\n{text[-tail:]}"


def expire(*_):
    raise TimeoutError


def analyse(raw: mbox.Raw) -> tuple:
    def unreadable(problem):
        found = judge.Verdict(score=judge.ACCEPT, problem=problem).fields()
        key = "content:" + hashlib.sha256(raw.data or f"{raw.offset}:{raw.length}".encode()).hexdigest()
        return (raw.offset, raw.length, key, "", "", "", "", "", "[]", "", "", judge.ACCEPT, dumps(found))

    if raw.data is None:
        return unreadable("the message is too large")
    signal.signal(signal.SIGALRM, expire)
    signal.alarm(SECONDS)
    try:
        mail = parse(raw.data)
        found = judge.judge(mail)
        files = ", ".join(item.name or item.type for item in mail.attachments if not item.inline)
        text = trim("\n".join([mail.text, *attached_text(mail)]), *KEPT)
        row = (
            mail.key,
            mail.message_id,
            mail.date,
            mail.sender,
            mail.address,
            mail.subject,
            dumps(mail.labels),
        )
        return (raw.offset, raw.length, *row, files[:500], text, found.score, dumps(found.fields()))
    except TimeoutError:
        return unreadable("reading the message took too long")
    except Exception:
        return unreadable("the message could not be read")
    finally:
        signal.alarm(0)


def attached_text(mail) -> list[str]:
    texts = [judge.pdf_text(item.data)[0] for item in mail.attachments if judge.is_pdf(item)]
    return [f"[Attached PDF]\n{text[:2500]}" for text in texts if text][:3]


def forget(db: sqlite3.Connection, dump: str) -> None:
    """Clear what was read from a dump, so that new rules can look again. Verdicts stay, and nothing that was sent is forgotten."""
    mine = "(SELECT m.id FROM messages m JOIN sources s ON s.id = source WHERE dump = ?)"
    if db.execute(
        f"SELECT 1 FROM documents WHERE state != 'ready' AND message IN {mine}", (dump,)
    ).fetchone():
        raise SystemExit("Files of this dump are in papers already. It cannot be read again.")
    with db:
        db.execute("UPDATE messages SET primary_id = NULL")
        for table in ("documents", "samples"):
            db.execute(f"DELETE FROM {table} WHERE message IN {mine}", (dump,))
        db.execute(f"DELETE FROM messages WHERE id IN {mine}", (dump,))
        db.execute("UPDATE sources SET scanned_to = 0, done = 0 WHERE dump = ?", (dump,))


def scan(db: sqlite3.Connection, dump: str, paths: list[Path], workers: int) -> None:
    columns = "offset, length, key, message_id, date, sender, address, subject, labels, files, excerpt, score, found"
    insert = f"INSERT INTO messages (source, {columns}) VALUES ({','.join('?' * 14)})"
    with multiprocessing.get_context("spawn").Pool(workers) as pool:

        def store(row, batch):
            space()
            results = pool.map(analyse, batch, chunksize=8)
            results = [
                tuple(v.encode("utf-8", "replace").decode() if isinstance(v, str) else v for v in r)
                for r in results
            ]
            with db:
                db.executemany(insert, [(row["id"], *result) for result in results])
                db.execute(
                    "UPDATE sources SET scanned_to = ? WHERE id = ?",
                    (batch[-1].offset + batch[-1].length, row["id"]),
                )

        for found in mbox.sources(paths):
            row = source(db, dump, found)
            if row["done"]:
                continue
            batch, size, seen = [], 0, 0
            for raw in mbox.messages(found.file, row["scanned_to"]):
                if raw.offset < 0:
                    continue
                batch.append(raw)
                size += len(raw.data or b"")
                if len(batch) >= BATCH_MESSAGES or size >= BATCH_BYTES:
                    store(row, batch)
                    seen += len(batch)
                    batch, size = [], 0
                    say(f"{dump}: {seen} messages, {100 * (raw.offset + raw.length) // found.size}%")
            if batch:
                store(row, batch)
            with db:
                db.execute("UPDATE sources SET done = 1 WHERE id = ?", (row["id"],))


def ruled(rules: list[sqlite3.Row], row: sqlite3.Row) -> sqlite3.Row | None:
    """The most exact local rule: an address before a domain, a subject before none."""
    fits = [
        rule
        for rule in rules
        if rule["sender"] in (row["address"], "@" + domain(row["address"]))
        and (not rule["subject"] or re.search(rule["subject"], row["subject"], re.I))
    ]
    return max(
        fits, key=lambda rule: (not rule["sender"].startswith("@"), bool(rule["subject"])), default=None
    )


def outcome(
    row: sqlite3.Row, found: dict, rule: sqlite3.Row | None, verdict: sqlite3.Row | None
) -> tuple[str, str]:
    """What one message is on its own. Changes what was found to what the verdict knows better."""
    labels = {label.lower() for label in json.loads(row["labels"])}
    if "spam" in labels:
        return "spam", "Gmail put it in Spam"
    if labels & {"draft", "drafts"}:
        return "not_receipt", "a draft"
    if labels & {"chat", "chats"}:
        return "not_receipt", "a chat"
    score = (
        min(row["score"], judge.ACCEPT - 1) if "sent" in labels and "inbox" not in labels else row["score"]
    )
    because = "; ".join(found["reasons"])
    if rule:
        if rule["outcome"] == "not_receipt":
            return "not_receipt", f"local rule {rule['id']}"
        if rule["outcome"] == "needs_visit":
            return "needs_visit", f"local rule {rule['id']}"
        because = f"local rule {rule['id']}"
    elif verdict:
        if verdict["problem"]:
            return "needs_person", f"{verdict['model']} gave no usable verdict: {verdict['problem']}"
        said = json.loads(verdict["verdict"])
        because = f"{verdict['model']}: {said['reason']}"
        if said["outcome"] == "not_receipt":
            return "not_receipt", because
        found["vendor"] = said["vendor"] or found["vendor"]
        found["number"] = said["order_number"] or found["number"]
        if said["total"] and float(said["total"]):
            found["amount"] = (
                judge.figure(said["total"])
                if re.search(r"\.\d\d$", said["total"])
                else f"{float(said['total']):.2f}"
            )
            found["currency"] = said["currency"] or found["currency"] or "USD"
        found["refund"] = said["outcome"] == "refund"
        if said["outcome"] in ("needs_visit", "needs_person"):
            return said["outcome"], because
        if not found["documents"] and said["document"] == "email" and said["total"]:
            found["documents"], found["problem"] = [{"part": -1, "type": "html"}], ""
    elif score < judge.UNSURE:
        return "not_receipt", because or "nothing points to a receipt"
    elif score < judge.ACCEPT:
        return "uncertain", because
    if found["documents"]:
        return "ready", because
    if found["visit"]:
        return "needs_visit", because
    return "needs_person", found["problem"] or "nothing to file was found"


def trusted(found: dict, score: int, said: dict) -> bool:
    """Whether a second opinion overrules the rules. An attached invoice is kept even if it does not say that it was paid."""
    if score < judge.ACCEPT or said["outcome"] in ("receipt", "refund"):
        return True
    if said["outcome"] == "not_receipt":
        return not any(d["type"] == "pdf" and d["amount"] for d in found["documents"])
    return not (found["documents"] and found["amount"])


def rank(one: dict) -> tuple:
    found = one["found"]
    kinds = {d["type"] for d in found["documents"]}
    return (
        one["filed"],
        one["outcome"] == "ready",
        not found["shipping"],
        "pdf" in kinds,
        bool(found["amount"]),
        found["size"],
        -one["id"],
    )


def part_of(db: sqlite3.Connection) -> None:
    """Link delivery notices and questions to the receipt of their order when the order number alone did not."""
    whole, parts = [], []
    for row in db.execute("SELECT * FROM messages WHERE outcome IN ('ready', 'filed') ORDER BY date, id"):
        found = json.loads(row["plan"])
        later = (found["shipping"] or judge.LATER.search(row["subject"])) and row["outcome"] == "ready"
        (parts if later else whole).append((row, found))
    orders, sums = {}, defaultdict(list)

    for row, found in whole:
        for number in judge.numbers(row["excerpt"]) | {found["number"].upper()} - {""}:
            orders.setdefault((found["domain"], number), row["id"])
        sums[found["domain"], found["currency"], found["amount"]].append(row)
    links = []
    for row, found in parts:
        first = orders.get((found["domain"], found["number"].upper())) if found["number"] else None
        if not found["number"]:
            same = sums[found["domain"], found["currency"], found["amount"]] if found["amount"] else []
            first = next((other["id"] for other in same if close(row["date"], other["date"], 45)), None)
        if first:
            links.append((first, row["id"]))
        elif not found["number"]:
            sums[found["domain"], found["currency"], found["amount"]].append(row)
    with db:
        db.executemany(
            "UPDATE messages SET outcome = 'linked', reason = 'the same order', primary_id = ? WHERE id = ?",
            links,
        )


def covers(kept: dict, one: dict, part: bool) -> bool:
    if kept["outcome"] == "uncertain" or (
        one["outcome"] == "uncertain" and kept["outcome"] != "ready" and not kept["filed"]
    ):
        return False
    return one["found"]["amount"] in ("", kept["found"]["amount"]) or (part and not kept["found"]["shipping"])


def decide(db: sqlite3.Connection) -> None:
    """Give every message one outcome. Starts over each time, except for what is filed or on its way."""
    rules = db.execute("SELECT * FROM rules").fetchall()
    verdicts = {row["key"]: row for row in db.execute("SELECT * FROM verdicts")}
    checks = {row["key"]: row for row in db.execute("SELECT * FROM checks WHERE problem = ''")}
    fixed = {row[0] for row in db.execute("SELECT DISTINCT message FROM documents WHERE state != 'ready'")}
    fixed |= {row[0] for row in db.execute("SELECT id FROM messages WHERE outcome = 'filed'")}
    unprintable = {
        row[0]
        for row in db.execute(
            "SELECT id FROM messages WHERE outcome = 'needs_person' AND reason LIKE 'printing: %'"
        )
    }
    firsts: dict[str, int] = {}
    # A copy outside Spam stands for its twin in Spam.
    for row in db.execute("SELECT id, key FROM messages ORDER BY labels LIKE '%\"Spam\"%', id"):
        if row["id"] in fixed or row["key"] not in firsts:
            firsts[row["key"]] = row["id"]
    updates, orders = [], defaultdict(list)
    for row in db.execute("SELECT * FROM messages"):
        first = firsts[row["key"]]
        if row["id"] != first and row["id"] not in fixed:
            updates.append(("duplicate", "the same message", first, "{}", row["id"]))
            continue
        if row["id"] in unprintable:
            continue
        found = json.loads(row["found"])
        rule = ruled(rules, row)
        verdict = verdicts.get(row["key"])
        if (
            not verdict
            and (second := checks.get(row["key"]))
            and trusted(found, row["score"], json.loads(second["verdict"]))
        ):
            verdict = second
        result, why = outcome(row, found, rule, verdict)
        filed = row["id"] in fixed
        if filed:
            result, why, found = row["outcome"], row["reason"], json.loads(row["plan"]) or found
        one = {
            "id": row["id"],
            "outcome": result,
            "why": why,
            "found": found,
            "filed": filed,
            "primary": None,
        }
        one["day"] = row["date"][:10]
        if found["number"] and (result in ("ready", "needs_visit", "uncertain") or filed):
            orders[(found["domain"], found["number"].upper(), found["refund"])].append(one)
        else:
            updates.append((result, why, None, dumps(found), row["id"]))
    for group in orders.values():
        kept: list[dict] = []
        for one in sorted(group, key=rank, reverse=True):
            # One number with two totals may be two payments, so both stay, but a parcel is a part of its order.
            part = one["found"]["shipping"] or one["outcome"] == "uncertain"
            same = next((k for k in kept if covers(k, one, part)), None)
            if same and not one["filed"]:
                one |= {"outcome": "linked", "why": "the same order", "primary": same["id"]}
            else:
                kept.append(one)
            updates.append((one["outcome"], one["why"], one["primary"], dumps(one["found"]), one["id"]))
    with db:
        db.executemany(
            "UPDATE messages SET outcome = ?, reason = ?, primary_id = ?, plan = ? WHERE id = ?", updates
        )
    part_of(db)
    with db:
        db.execute(
            "DELETE FROM documents WHERE state = 'ready' AND message NOT IN (SELECT id FROM messages WHERE outcome = 'ready')"
        )
    match(db)


def ask(db: sqlite3.Connection, size: int, wait: int, most: int | None, workers: int) -> None:
    """Get verdicts for uncertain messages. A usage limit pauses the run, and nothing is asked twice."""
    rows = db.execute(
        "SELECT * FROM messages WHERE outcome = 'uncertain' AND key NOT IN (SELECT key FROM verdicts) ORDER BY id"
    ).fetchall()[:most]
    question(db, rows, "verdicts", size, wait, workers)
    decide(db)


def check(db: sqlite3.Connection, side: str, size: int, wait: int, most: int | None, workers: int) -> None:
    """Get a second opinion on what the rules decided alone. `decide` takes it into account."""
    sides = {
        "accepted": "outcome IN ('ready', 'needs_visit', 'needs_person', 'in_papers')",
        "rejected": "outcome = 'not_receipt' AND reason NOT LIKE 'local rule%' AND (score > 0 OR found LIKE '%labelled total%')",
    }
    rows = db.execute(
        f"SELECT * FROM messages WHERE {sides[side]} AND key NOT IN (SELECT key FROM verdicts) "
        "AND key NOT IN (SELECT key FROM checks) ORDER BY score DESC, id"
    ).fetchall()[:most]
    question(db, rows, "checks", size, wait, workers)


def question(
    db: sqlite3.Connection, rows: list[sqlite3.Row], table: str, size: int, wait: int, workers: int
) -> None:
    if not sonnet.token():
        say(f"Claude Code is signed in with a {sonnet.signed_in()} subscription")
    say(f"{len(rows)} messages to ask about")
    items = [
        {
            **{k: row[k] for k in ("id", "sender", "address", "date", "subject", "files", "key")},
            "text": trim(row["excerpt"], *ASKED),
        }
        for row in rows
    ]
    done = 0
    with ThreadPoolExecutor(workers) as pool:
        jobs = [
            pool.submit(answer, items[start : start + size], wait) for start in range(0, len(items), size)
        ]
        try:
            for job in as_completed(jobs):
                verdicts = job.result()
                with db:
                    db.executemany(
                        f"INSERT OR REPLACE INTO {table} (key, model, verdict, problem) VALUES (?, ?, ?, ?)",
                        verdicts,
                    )
                done += len(verdicts)
                say(f"{done} of {len(items)} asked")
        except BaseException:
            pool.shutdown(wait=False, cancel_futures=True)
            raise


def answer(batch: list[dict], wait: int) -> list[tuple]:
    """A verdict for each message. Those without a usable one are asked about once more, alone."""
    verdicts = []
    answers, model = reply(batch, wait)
    for item in batch:
        problem = sonnet.check(answers.get(item["id"]), item)
        if problem:
            again, model = reply([item], wait)
            answers[item["id"]] = again.get(item["id"])
            problem = sonnet.check(answers[item["id"]], item)
        verdicts.append((item["key"], model, dumps(answers[item["id"]]), problem))
    return verdicts


def reply(batch: list[dict], wait: int) -> tuple[dict, str]:
    failures = 0
    while True:
        try:
            return sonnet.ask(batch)
        except sonnet.Limited:
            if not wait:
                raise SystemExit("The usage limit is reached. Run the same command again later.") from None
            say(f"The usage limit is reached. Next try in {wait} minutes.")
            time.sleep(wait * 60)
            if not sonnet.token():
                sonnet.signed_in()
        except (sonnet.Unavailable, subprocess.TimeoutExpired):
            failures += 1
            if failures == 3:
                raise SystemExit(
                    "Claude Code failed three times. Nothing was lost; run the same command again."
                ) from None
            time.sleep(20 * failures)


def fetch(db: sqlite3.Connection, ids: list[int]):
    """The raw bytes of some messages, in one pass over each archive."""
    wanted = defaultdict(list)
    paths = []
    marks = ",".join(map(str, ids)) or "NULL"
    for row in db.execute(
        f"SELECT m.*, path, member, s.size, s.mtime FROM messages m JOIN sources s ON s.id = source WHERE m.id IN ({marks}) ORDER BY source, offset"
    ):
        wanted[row["path"], row["member"]].append(row)
        if Path(row["path"]) not in paths:
            paths.append(Path(row["path"]))
    for found in mbox.sources(paths):
        at = 0
        for row in wanted.get((str(found.path), found.member), []):
            if (row["size"], row["mtime"]) != (found.size, found.mtime):
                raise SystemExit("A dump changed since it was read.")
            mbox.skip(found.file, row["offset"] - at)
            data = found.file.read(row["length"])
            at = row["offset"] + row["length"]
            if len(data) != row["length"]:
                raise EOFError("The file is shorter than the ledger says")
            yield row, data


def prepare(db: sqlite3.Connection, workers: int) -> None:
    """Write the file of every receipt that is ready: the attachment as it came, or the message as a PDF."""
    ids = [
        r[0]
        for r in db.execute(
            "SELECT id FROM messages WHERE outcome = 'ready' AND id NOT IN (SELECT message FROM documents)"
        )
    ]
    say(f"{len(ids)} receipts to prepare")
    done = 0
    with ThreadPoolExecutor(workers) as pool:
        waiting = []
        for row, data in fetch(db, ids):
            waiting.append((row, pool.submit(produce, json.loads(row["plan"]), data)))
            if len(waiting) >= workers * 2:
                keep(db, *waiting.pop(0))
                done += 1
                if done % 100 == 0:
                    space()
                    say(f"{done} of {len(ids)} prepared")
        for one in waiting:
            keep(db, *one)
    match(db)


def produce(plan: dict, data: bytes) -> list[tuple[dict, bytes]] | str:
    mail = parse(data)
    made = []
    for item in plan["documents"]:
        if item["part"] >= 0:
            content = next(a.data for a in mail.attachments if a.part == item["part"])
        else:
            try:
                content = render(mail)
            except (subprocess.SubprocessError, OSError):
                return "printing: the message could not be printed"
            text, problem = judge.pdf_text(content)
            shown = re.sub(r"\D", "", text)
            if problem or (plan["amount"] and plan["amount"].split(".")[0] not in shown):
                return "printing: the total is missing from the printed page"
            item = {**item, "type": "pdf"}
        made.append((item, content))
    return made


def keep(db: sqlite3.Connection, row: sqlite3.Row, job) -> None:
    made = job.result()
    with db:
        if isinstance(made, str):
            db.execute(
                "UPDATE messages SET outcome = 'needs_person', reason = ? WHERE id = ?", (made, row["id"])
            )
            return
        plan = json.loads(row["plan"])
        for item, content in made:
            sha256 = hashlib.sha256(content).hexdigest()
            path = document_path(sha256, item["type"])
            part = path.with_suffix(".part")
            part.write_bytes(content)
            part.replace(path)
            db.execute(
                "INSERT INTO documents (message, part, type, sha256, bytes, amount, currency, number) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                (
                    row["id"],
                    item["part"],
                    item["type"],
                    sha256,
                    len(content),
                    item.get("amount") or plan["amount"],
                    item.get("currency") or plan["currency"],
                    item.get("number") or plan["number"],
                ),
            )


def words(name: str) -> set[str]:
    return {
        w
        for w in re.findall(r"[a-z0-9]{3,}", name.lower())
        if w not in {"inc", "llc", "the", "com", "store", "and", "ltd", "corp"}
    }


def match(db: sqlite3.Connection) -> None:
    """Hold back receipts that papers had before this tool filed anything."""
    ours = {row[0] for row in db.execute("SELECT paper FROM documents WHERE paper IS NOT NULL")}
    before = [row for row in db.execute("SELECT * FROM papers") if row["id"] not in ours]
    for row in db.execute("SELECT * FROM messages WHERE outcome IN ('ready', 'needs_visit')").fetchall():
        if db.execute(
            "SELECT 1 FROM documents WHERE message = ? AND state != 'ready'", (row["id"],)
        ).fetchone():
            continue
        plan = json.loads(row["plan"])
        names = words(plan["vendor"]) | words(plan["domain"].split(".")[0])
        for paper in before:
            vendor = bool(names & words(paper["sender"]))
            total = bool(plan["amount"]) and paper["amount"] == plan["currency"] + plan["amount"]
            near = close(row["date"], paper["date"])
            both = bool(plan["number"] and paper["number"])
            number = both and plan["number"].upper() == paper["number"].upper()
            if (number and (vendor or total)) or (vendor and total and near and not both):
                with db:
                    db.execute(
                        "UPDATE messages SET outcome = 'in_papers', reason = 'papers has it', paper = ? WHERE id = ?",
                        (paper["id"], row["id"]),
                    )
                    db.execute("DELETE FROM documents WHERE message = ?", (row["id"],))
                break


def close(one: str, other: str, days: int = 3) -> bool:
    try:
        return abs(date.fromisoformat(one[:10]) - date.fromisoformat(other[:10])) <= timedelta(days=days)
    except ValueError:
        return False


def papers(db: sqlite3.Connection, listed: list[dict]) -> None:
    """Remember what papers holds, from the answers of its list tool."""
    with db:
        db.executemany(
            "INSERT OR REPLACE INTO papers VALUES (?, ?, ?, ?, ?)",
            [[str(p.get(k) or "") for k in ("id", "sender", "date", "amount", "number")] for p in listed],
        )
    match(db)


def following(db: sqlite3.Connection, most: int, varied: bool) -> list[dict]:
    """The next files to send. A pilot takes as many vendors and kinds of file as it can."""
    rows = db.execute(
        "SELECT d.id, d.type, d.bytes, d.part, plan FROM documents d JOIN messages m ON m.id = message WHERE d.state = 'ready' ORDER BY m.date DESC, d.id"
    ).fetchall()
    if varied:
        random.Random(0).shuffle(rows)
        kinds = defaultdict(list)
        seen = set()
        for row in rows:
            plan = json.loads(row["plan"])
            if plan["domain"] not in seen:
                seen.add(plan["domain"])
                kinds[row["type"], row["part"] < 0, plan["refund"]].append(row)
        rows = []
        while any(kinds.values()):
            rows += [group.pop() for group in kinds.values() if group]
    return [{"document": row["id"], "type": row["type"], "bytes": row["bytes"]} for row in rows[:most]]


def send(db: sqlite3.Connection, document: int, upload: str, address: str) -> None:
    """Send one file with the address and the single-use header of papers, each on a line.

    Noted before it leaves, so a lost answer can be looked up.
    """
    address, _, header = address.strip().partition("\n")
    if not re.fullmatch(r"https://[\w.-]+(:\d+)?/[\w./?=&%~-]+", address):
        raise SystemExit("This is not an upload address")
    if header and not re.fullmatch(r"Authorization: Bearer [\w.~+/=-]+", header):
        raise SystemExit("This is not the header of an upload")
    row = db.execute("SELECT * FROM documents WHERE id = ?", (document,)).fetchone()
    if not row or row["state"] != "ready":
        raise SystemExit("This document is not waiting to be sent")
    path = document_path(row["sha256"], row["type"])
    if hashlib.sha256(path.read_bytes()).hexdigest() != row["sha256"]:
        raise SystemExit("The file changed since it was prepared")
    with db:
        db.execute("UPDATE documents SET state = 'sending', upload = ? WHERE id = ?", (upload, document))
    done = subprocess.run(
        [
            "curl",
            "--fail-with-body",
            "--silent",
            "--max-time",
            "300",
            "-F",
            f"file=@{path};filename=receipt.{row['type']}",
            "-K",
            "-",
        ],
        input=f'url = "{address}"\n' + (f'header = "{header}"\n' if header else ""),
        capture_output=True,
        text=True,
    )
    if done.returncode:
        raise SystemExit(
            f"curl ended with {done.returncode}. Ask papers about the upload before sending again."
        )


def settle(db: sqlite3.Connection, document: int, paper: str | None) -> None:
    """Note the paper of an upload, or that nothing arrived."""
    with db:
        if paper is None:
            db.execute(
                "UPDATE documents SET state = 'ready', upload = NULL WHERE id = ? AND state = 'sending'",
                (document,),
            )
            return
        db.execute("UPDATE documents SET state = 'filed', paper = ? WHERE id = ?", (paper, document))
        db.execute(
            """UPDATE messages SET outcome = 'filed', paper = (SELECT group_concat(paper) FROM documents WHERE message = messages.id)
            WHERE id = (SELECT message FROM documents WHERE id = ?)
            AND NOT EXISTS (SELECT 1 FROM documents WHERE message = messages.id AND state != 'filed')""",
            (document,),
        )


def filed(db: sqlite3.Connection) -> list[dict]:
    """What the emails of filed papers say, to compare with papers."""
    return [
        {
            "document": row["id"],
            "paper": row["paper"],
            "upload": row["upload"],
            "state": row["state"],
            "type": row["type"],
            "printed": row["part"] < 0,
            "vendor": json.loads(row["plan"])["vendor"],
            "date": row["date"],
            "amount": row["currency"] + row["amount"],
            "number": row["number"],
        }
        for row in db.execute(
            "SELECT d.*, m.date, m.plan FROM documents d JOIN messages m ON m.id = message WHERE d.state != 'ready' ORDER BY d.id"
        )
    ]


ACCEPTED = ("ready", "filed", "in_papers", "linked", "needs_visit", "needs_person")


def sample(db: sqlite3.Connection, each: int, seed: int) -> None:
    """Copy random messages of each side out of the dumps, for somebody to read."""
    sides = {
        "accepted": f"outcome IN {ACCEPTED} AND key NOT IN (SELECT key FROM verdicts)",
        "rejected": "outcome = 'not_receipt' AND key NOT IN (SELECT key FROM verdicts)",
        "sonnet accepted": f"outcome IN {ACCEPTED} AND key IN (SELECT key FROM verdicts)",
        "sonnet rejected": "outcome = 'not_receipt' AND key IN (SELECT key FROM verdicts)",
    }
    chosen = []
    with db:
        for side, condition in sides.items():
            ids = [row[0] for row in db.execute(f"SELECT id FROM messages WHERE {condition} ORDER BY id")]
            picked = random.Random(seed).sample(ids, min(each, len(ids)))
            db.executemany(
                "INSERT OR IGNORE INTO samples (message, side) VALUES (?, ?)", [(i, side) for i in picked]
            )
            chosen += picked
    folder = home() / "samples"
    folder.mkdir(exist_ok=True)
    for row, data in fetch(db, [i for i in chosen if not (folder / f"{i}.eml").exists()]):
        (folder / f"{row['id']}.eml").write_bytes(data.partition(b"\n")[2])


def rates(db: sqlite3.Connection) -> dict:
    """Error rates with a 95% Wilson interval."""
    result = {}
    for side, size, wrong, unread in db.execute(
        "SELECT side, count(verdict), count(*) FILTER (WHERE verdict = 'wrong'), count(*) - count(verdict) FROM samples GROUP BY side"
    ):
        low = high = None
        if size:
            z, p = 1.96, wrong / size
            middle = p + z * z / (2 * size)
            spread = z * (p * (1 - p) / size + z * z / (4 * size * size)) ** 0.5
            low, high = (round(100 * (middle + s * spread) / (1 + z * z / size), 1) for s in (-1, 1))
        result[side] = {"read": size, "wrong": wrong, "percent_95": [low, high], "unread": unread}
    return result


def lists(db: sqlite3.Connection) -> dict[str, int]:
    """The follow-up lists, as CSV files beside the ledger."""
    counts = {}
    for name in ("needs_visit", "needs_person", "in_papers"):
        path = home() / f"{name}.csv"
        with open(path, "w", newline="", encoding="utf-8", opener=lambda p, f: os.open(p, f, 0o600)) as file:
            out = csv.writer(file)
            out.writerow(
                [
                    "vendor",
                    "date",
                    "order number",
                    "amount",
                    "reason",
                    "link",
                    "subject",
                    "paper",
                    "dump",
                    "message",
                ]
            )
            counts[name] = 0
            for row in db.execute(
                "SELECT m.*, dump FROM messages m JOIN sources s ON s.id = source WHERE outcome = ? ORDER BY date",
                (name,),
            ):
                plan = json.loads(row["plan"])
                amount = f"{plan['currency']} {plan['amount']}".strip()
                cells = [
                    plan["vendor"],
                    row["date"][:10],
                    plan["number"],
                    amount,
                    row["reason"],
                    plan["visit"],
                    row["subject"],
                ]
                cells += [row["paper"] or "", row["dump"], row["message_id"]]
                # A spreadsheet would run a cell that starts like a formula.
                out.writerow([f"'{c}" if c[:1] in ("=", "+", "-", "@", "\t") else c for c in cells])
                counts[name] += 1
    return counts


def explain() -> str:
    return "\n".join(f"{name:13}{meaning}" for name, meaning in OUTCOMES.items())
