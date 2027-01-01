import argparse
import json
import os
import sys
from pathlib import Path

from . import ledger, steps


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(prog="mailreceipts", description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)

    def command(name, text, *arguments):
        sub = commands.add_parser(name, help=text, description=text)
        for flags, options in arguments:
            sub.add_argument(*flags, **options)

    dump = [(["dump"], {"help": "a name for the dump"}), (["paths"], {"nargs": "+", "type": Path})]
    workers = (["--workers"], {"type": int, "default": max(2, (os.cpu_count() or 4) - 3)})
    command("count", "count the messages of a dump", *dump)
    command(
        "scan",
        "read a dump into the ledger",
        *dump,
        workers,
        (["--again"], {"action": "store_true", "help": "with changed rules"}),
    )
    command("decide", "give every message one outcome")
    asking = [
        (["--batch"], {"type": int, "default": 10}),
        (
            ["--wait"],
            {"type": int, "default": 0, "help": "minutes between tries at a usage limit, 0 to stop"},
        ),
        (["--most"], {"type": int}),
        (["--workers"], {"type": int, "default": 3}),
    ]
    command("ask", "ask Claude about uncertain messages", *asking)
    command(
        "check",
        "ask Claude about messages the rules decided",
        (["side"], {"choices": ["accepted", "rejected"]}),
        *asking,
    )
    command(
        "rule",
        "save a local rule, then decide again",
        (["sender"], {"help": "an address, or @domain"}),
        (["outcome"], {"choices": ["receipt", "not_receipt", "needs_visit"]}),
        (["--subject"], {"default": "", "help": "a regular expression"}),
        (["--why"], {"required": True}),
    )
    command("prepare", "write the files to send", (["--workers"], {"type": int, "default": 4}))
    command("papers", "read answers of the papers list tool from standard input, as JSON")
    command(
        "next",
        "the next files to send",
        (["-n"], {"type": int, "default": 20}),
        (["--pilot"], {"action": "store_true"}),
    )
    command(
        "send",
        "send one file, with the address and header of papers on standard input",
        (["document"], {"type": int}),
        (["upload"], {}),
    )
    command(
        "settle", "note the paper of an upload", (["document"], {"type": int}), (["paper"], {"nargs": "?"})
    )
    command("filed", "what the emails of sent files say")
    command(
        "sample",
        "copy random messages out to check",
        (["--each"], {"type": int, "default": 50}),
        (["--seed"], {"type": int, "default": 1}),
    )
    command(
        "mark",
        "note the check of a sampled message",
        (["message"], {"type": int}),
        (["verdict"], {"choices": ["right", "wrong"]}),
        (["--note"], {"default": ""}),
    )
    command("rates", "error rates of the sample")
    command("lists", "write the follow-up lists")
    command("status", "counts per dump and outcome")
    command("outcomes", "what the outcomes mean")
    given = parser.parse_args(argv)

    if given.command == "outcomes":
        print(steps.explain())
        return
    db = ledger.connect()
    answer = None
    match given.command:
        case "count":
            steps.count(db, given.dump, given.paths)
        case "scan":
            if given.again:
                steps.forget(db, given.dump)
            steps.scan(db, given.dump, given.paths, given.workers)
        case "decide":
            steps.decide(db)
        case "ask":
            steps.ask(db, given.batch, given.wait, given.most, given.workers)
        case "check":
            steps.check(db, given.side, given.batch, given.wait, given.most, given.workers)
        case "rule":
            with db:
                db.execute(
                    "INSERT OR REPLACE INTO rules (sender, subject, outcome, why) VALUES (?, ?, ?, ?)",
                    (given.sender.lower(), given.subject, given.outcome, given.why),
                )
            steps.decide(db)
        case "prepare":
            steps.prepare(db, given.workers)
        case "papers":
            steps.papers(db, json.load(sys.stdin))
        case "next":
            answer = steps.following(db, given.n, given.pilot)
        case "send":
            steps.send(db, given.document, given.upload, sys.stdin.read().strip())
        case "settle":
            steps.settle(db, given.document, given.paper)
        case "filed":
            answer = steps.filed(db)
        case "sample":
            steps.sample(db, given.each, given.seed)
            answer = steps.rates(db)
        case "mark":
            with db:
                db.execute(
                    "UPDATE samples SET verdict = ?, note = ? WHERE message = ?",
                    (given.verdict, given.note, given.message),
                )
        case "rates":
            answer = steps.rates(db)
        case "lists":
            answer = steps.lists(db)
    print(json.dumps(answer if answer is not None else ledger.totals(db), indent=1, ensure_ascii=False))


if __name__ == "__main__":
    main()
