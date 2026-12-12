const $ = (id) => document.getElementById(id);
const status = (message) => {
    $("status").textContent = message;
};
const encoder = new TextEncoder(),
    decoder = new TextDecoder();
let wasm,
    current,
    romImage,
    entry = "",
    prefix = "",
    shifted = false;
let joined = false;
let playing = false,
    generation = 0,
    dots = [],
    lines = [];
const source = $("source"),
    sample = $("sample"),
    budget = $("budget");
const octal = {
    program:
        "00 01 02 03 04 10 11 12 13 14 20 21 22 23 24 30 31 32 33 34 40 41 42 43 44",
    memory: "05 15 25 35 45",
    digits: "06 07 64 16 17 65 26 27 66 36 37 67 46 47",
    arith: "63 62 56 54 57 55 77 74 76",
    science: "61 60 52 50 53 51 72 70 73 71",
};
// Face, shifted legend, command, alternate command. Key positions follow HP fig. 29.
const banks = {
    program: [
        ["LOAD", "MARK"],
        ["REWIND", "FILE"],
        ["RECORD", "DATA"],
        ["LIST", ""],
        ["CALL\nALPHA", "", "alpha"],
        ["GO TO", ""],
        ["LABEL", ""],
        ["SET\nFLAG", ""],
        ["STEP", "", "step"],
        ["RESET\nBKSTEP", "", "reset"],
        ...Array.from("ABCDEFGHIJKLMNO", (ch, i) => [
            ch,
            [
                "GO SUB",
                "RETURN",
                "PAUSE",
                "FOR",
                "NEXT",
                "IF",
                "X < Y",
                "X = Y",
                "X ≥ Y",
                "NOP",
                "MEMORY",
                "LD & GO",
                "SPACE",
                "DELETE",
                "INSERT",
            ][i],
            ch,
            i === 12 ? "SPACE" : null,
        ]),
    ],
    memory: [
        ["CLEAR", "", "CLEAR"],
        ["STORE", "", "STO"],
        ["RECALL", "", "RCL"],
        ["END", "", "end"],
        ["RUN\nSTOP", "", "run"],
    ],
    digits: [
        ["+/−", "FIX", "CHS", "FIX"],
        ["E EX", "SCI", "EEX"],
        ["CL X", "SCI 3", "CLX"],
        ...Array.from("7894561230.", (ch) => [
            ch,
            ch === "." ? "π" : "",
            ch,
            ch === "." ? "PI" : null,
        ]),
    ],
    arith: [
        ["÷", "", "/"],
        ["PRINT", "STACK", "PRINT"],
        ["×", "", "*"],
        ["R ↓", "", "RDN"],
        ["−", "", "-"],
        ["R ↑", "", "RUP"],
        ["+", "", "+"],
        ["X ⇄ Y", "", "X<>Y"],
        ["ENTER ↑", "LAST X", "ENTER", "LASTX"],
    ],
    science: [
        ["f", "", "shift"],
        ["f⁻¹", "", "inverse"],
        ["SIN", "Yˣ", "SIN", "Y^X"],
        ["LN", "eˣ", "LN", "EXP"],
        ["COS", "1/X", "COS", "1/X"],
        ["LOG", "√X", "LOG", "SQRT"],
        ["TAN", "INT", "TAN", "INT"],
        ["Σ+", "MEAN"],
        ["P → R", "DMS"],
        ["ACC+", "DEV"],
    ],
};
const byCode = new Map();
const down = new Map();
function closeSwitch(input, code) {
    if (down.has(input)) return;
    if (![...down.values()].includes(code)) present(invoke(10, code));
    down.set(input, code);
    if (!playing && !current.ended) startClock(true);
}
function openSwitch(input) {
    const code = down.get(input);
    if (code === undefined) return;
    down.delete(input);
    if (romImage && ![...down.values()].includes(code)) {
        present(invoke(11, code));
        if (!playing && !current.ended) startClock(true);
    }
}
window.addEventListener("blur", () => {
    for (const input of down.keys()) openSwitch(input);
});
window.addEventListener("keyup", (e) => openSwitch(e.code));

for (const [bank, keys] of Object.entries(banks)) {
    const parent = document.querySelector('[data-bank="' + bank + '"]');
    keys.forEach(([face, legend, cmd, alt], i) => {
        const wrap = document.createElement("div"),
            cap = document.createElement("button"),
            label = document.createElement("span");
        const code = parseInt(octal[bank].split(" ")[i], 8);
        wrap.className =
            "kw" +
            ((bank === "digits" && face === "0") ||
            (bank === "arith" && cmd === "ENTER")
                ? " wide"
                : "");
        label.className = "legend";
        label.textContent = legend;
        cap.className = "cap";
        if (bank === "digits" && i >= 3) cap.classList.add("number");
        if (bank === "science" || (bank === "program" && i >= 10))
            cap.classList.add("bone");
        if (bank === "science" && i === 0) cap.classList.add("gold");
        if (bank === "arith" && [0, 2, 4, 6].includes(i))
            cap.classList.add("op");
        cap.textContent = face;
        cap.title = face.replace("\n", " ") + (legend ? " · " + legend : "");
        cap.setAttribute("aria-label", cap.title);
        cap.dataset.cmd = cmd ?? "";
        byCode.set(code, cap);
        cap.dataset.code = code;
        cap.onpointerdown = (e) => {
            if (!romImage || e.button !== 0) return;
            cap.setPointerCapture(e.pointerId);
            guard(() => closeSwitch(e.pointerId, code));
        };
        cap.onlostpointercapture = (e) => guard(() => openSwitch(e.pointerId));
        cap.onclick = (e) => {
            if (!romImage || e.detail === 0) guard(() => press(cmd, alt, code));
        };
        wrap.append(label, cap);
        parent.append(wrap);
    });
}

function invoke(action, arg = 0, input = "") {
    const bytes = typeof input === "string" ? encoder.encode(input) : input;
    const p = wasm.prepare(bytes.length);
    if (!p && bytes.length) throw Error("Input exceeds 256 KiB");
    new Uint8Array(wasm.memory.buffer, p, bytes.length).set(bytes);
    const addr = wasm.dispatch(action, arg);
    const result = JSON.parse(
        decoder.decode(
            new Uint8Array(wasm.memory.buffer, addr, wasm.reply_len()),
        ),
    );
    if (result.error) throw Error(result.error);
    return result;
}
function guard(fn) {
    try {
        return fn();
    } catch (e) {
        pause();
        status(e.message);
    }
}
const segmentMap = {
    0: 252,
    1: 96,
    2: 218,
    3: 242,
    4: 102,
    5: 182,
    6: 190,
    7: 224,
    8: 254,
    9: 246,
    "-": 2,
    ".": 1,
    E: 158,
};
function display(text, segments) {
    const el = $("digits"),
        ctx = el.getContext("2d");
    ctx.clearRect(0, 0, el.width, el.height);
    el.setAttribute("aria-label", "Numeric display " + text);
    const patterns =
        segments ??
        Array.from(text.padStart(16).slice(-16), (ch) => segmentMap[ch] ?? 0);
    const paths = [
        [
            [6, 4],
            [22, 4],
            [25, 7],
            [22, 10],
            [6, 10],
            [3, 7],
        ],
        [
            [24, 8],
            [27, 11],
            [26, 23],
            [23, 26],
            [21, 23],
            [22, 12],
        ],
        [
            [23, 28],
            [26, 31],
            [25, 43],
            [22, 47],
            [20, 43],
            [21, 31],
        ],
        [
            [5, 45],
            [20, 45],
            [23, 48],
            [20, 51],
            [5, 51],
            [2, 48],
        ],
        [
            [2, 29],
            [5, 32],
            [4, 43],
            [1, 46],
            [0, 43],
            [0, 32],
        ],
        [
            [3, 9],
            [6, 12],
            [5, 23],
            [2, 26],
            [0, 23],
            [1, 12],
        ],
        [
            [6, 25],
            [21, 25],
            [24, 28],
            [21, 31],
            [6, 31],
            [3, 28],
        ],
    ];
    patterns.forEach((mask, i) => {
        ctx.save();
        ctx.translate(4 + i * 33, 0);
        paths.forEach((poly, j) => {
            const on = mask & (128 >> j);
            ctx.fillStyle = on ? "#ff873f" : "#392018";
            ctx.shadowBlur = on ? 5 : 0;
            ctx.shadowColor = "#ff5c1d";
            ctx.beginPath();
            poly.forEach(([x, y], k) =>
                k ? ctx.lineTo(x, y) : ctx.moveTo(x, y),
            );
            ctx.closePath();
            ctx.fill();
        });
        ctx.shadowBlur = 1;
        if (mask & 1) {
            ctx.fillStyle = "#ff873f";
            ctx.fillRect(12, 41, 4, 4);
        }
        if (mask & 256) {
            ctx.fillStyle = "#ff873f";
            ctx.fillRect(29, 44, 2, 6);
        }
        ctx.restore();
    });
}
function raster(canvas, rows, height = rows.length) {
    height = Math.max(height, 1);
    canvas.width = 96;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#f5f0df";
    ctx.fillRect(0, 0, 96, height);
    ctx.fillStyle = "#302f27";
    const start = height - rows.length;
    rows.forEach((row, y) =>
        row.forEach((cell, i) => {
            for (let b = 0; b < 5; b++)
                if (cell & (16 >> b)) ctx.fillRect(i * 6 + b, start + y, 1, 1);
        }),
    );
}
const slip = $("slip");
const visibleScans = 68;
function drawSlip() {
    const travel = slip.scrollHeight - slip.clientHeight;
    const lastStart = Math.max(0, dots.length - visibleScans);
    const pitch = slip.getBoundingClientRect().height / visibleScans;
    const start =
        travel - slip.scrollTop <= 1
            ? lastStart
            : Math.min(
                  lastStart,
                  Math.max(0, Math.round(slip.scrollTop / pitch)),
              );
    raster($("strip"), dots.slice(start, start + visibleScans), visibleScans);
}
slip.addEventListener("scroll", drawSlip, { passive: true });
function refreshPaper(discarded = 0) {
    const atEnd = slip.scrollHeight - slip.clientHeight - slip.scrollTop <= 1;
    $("paper-track").style.height =
        Math.max(100, (dots.length * 100) / visibleScans) + "%";
    if (atEnd) slip.scrollTop = slip.scrollHeight;
    else if (discarded)
        slip.scrollTop -= (discarded * slip.clientHeight) / visibleScans;
    drawSlip();
    if ($("paper-dialog").open) readPaper();
}
function readPaper() {
    const layouts = {
        emma: { strips: 2, scans: 180, width: 150 },
        expanded: { strips: 4, scans: 370, width: 318 },
        "emma-dots": { strips: 2, scans: 176, width: 192 },
    };
    const layout = layouts[sample.value];
    const canJoin = layout && current?.ended &&
        dots.length === layout.strips * layout.scans + 10 * (layout.strips - 1);
    $("join").hidden = !canJoin;
    if (!canJoin) joined = false;
    $("join").textContent = joined ? "Unroll paper" : "Join strips";
    if (joined) {
        // Cut the blank feed lines and trim the right margin of the last strip.
        const roll = $("roll");
        roll.width = layout.width;
        roll.height = layout.scans;
        const strip = document.createElement("canvas");
        for (let i = 0; i < layout.strips; i++) {
            const start = i * (layout.scans + 10);
            raster(strip, dots.slice(start, start + layout.scans));
            roll.getContext("2d").drawImage(strip, i * 96, 0);
        }
    } else raster($("roll"), dots);
    $("transcript").textContent = lines.join("\n");
    $("save").disabled = !dots.length;
}
function pause() {
    playing = false;
    if (current?.mode === "keys") display(entry || current.display);
    generation++;
    $("run").textContent = "Run program";
}
function present(result) {
    current = result;
    let discarded = 0;
    for (const row of result.dots) dots.push(row);
    lines.push(...result.rows);
    // Bound the live paper viewer to a practical cross-browser canvas size.
    if (dots.length > 16000) {
        discarded = dots.length - 16000;
        dots = dots.slice(-16000);
        lines = lines.slice(-1600);
    }
    const busy =
        result.mode === "keys" &&
        playing &&
        !result.ended &&
        !result.outOfPaper &&
        activeMicros >= 140000;
    display(
        busy ? "----------------" : entry || result.display,
        result.segments,
    );
    if (result.dots.length || !dots.length) refreshPaper(discarded);
    else if ($("paper-dialog").open && (result.ended || result.rows.length))
        readPaper();
    status(
        result.mode === "MC6800"
            ? "MC6800 · PC $" +
                  result.pc.toString(16).toUpperCase().padStart(4, "0") +
                  (result.ended ? " · halted" : "")
            : (result.ended ? "End" : playing ? "Running" : "Ready") +
                  " · step " +
                  String(result.pc).padStart(4, "0") +
                  " · " +
                  result.used +
                  "/" +
                  budget.value,
    );
    for (const cap of byCode.values())
        cap.disabled = !cap.dataset.cmd && !romImage;
}
function load(sourceOrRom, isRom = false) {
    pause();
    const result =
        sourceOrRom === "diagnostic"
            ? invoke(7, +budget.value)
            : sourceOrRom === "emma-dots" ? invoke(13)
            : invoke(isRom ? 3 : 0, +budget.value, sourceOrRom);
    down.clear();
    romImage = isRom ? sourceOrRom : null;
    joined = false;
    dots = [];
    lines = [];
    entry = "";
    shifted = false;
    prefix = "";
    present(result);
    switches();
}
function selectDemo() {
    if (sample.value === "custom") {
        pause();
        $("tools").open = true;
        source.focus();
        return;
    }
    if (sample.value === "diag") {
        load("diagnostic", true);
        go();
        return;
    }
    if (sample.value === "emma-dots") {
        budget.value = "472";
        load("emma-dots", true);
        return;
    }
    const i = sample.value === "fizz" ? 0 : sample.value === "emma" ? 1 : 2;
    budget.value = i === 2 ? "2008" : "472";
    source.value = invoke(4, i).source;
    load(source.value);
}
function go() {
    if (playing) {
        pause();
        status("Paused");
        return;
    }
    if ($("mode-switch").value === "PRGM") {
        $("mode-switch").value = "RUN";
        if (!romImage) load(source.value);
    }
    if (current.ended) load(romImage ?? source.value, !!romImage);
    startClock(true);
}
let printingOnly = false;
let activeMicros = 0;
function startClock(runProgram) {
    pause();
    printingOnly = !runProgram;
    activeMicros = 0;
    playing = true;
    const id = generation;
    let last = performance.now();
    let fraction = 0;
    $("run").textContent = "Pause";
    function tick(now) {
        if (id !== generation) return;
        // Pause emulated time across suspended tabs and discard a long host stall.
        const us = Math.min(100, Math.max(0, now - last)) * 1000 + fraction;
        last = now;
        fraction = us - Math.floor(us);
        guard(() => {
            activeMicros += Math.floor(us);
            present(invoke(runProgram ? 8 : 9, Math.floor(us)));
            if (current.outOfPaper) {
                pause();
                status("OUT OF PAPER · load paper to continue");
            } else if (runProgram ? current.ended : !current.pending) pause();
            else requestAnimationFrame(tick);
        });
    }
    requestAnimationFrame(tick);
}
function step() {
    pause();
    if (!current.ended) {
        if (!current.pending) present(invoke(1, 1));
        if (current.pending) startClock(false);
    } else status("End · reset to step again");
}
function reset() {
    load(romImage ?? source.value, !!romImage);
}
function switches() {
    present(
        invoke(
            6,
            ($("printer-switch").value === "NORM" ? 1 : 0) |
                ($("mode-switch").value === "PRGM" ? 2 : 0) |
                ($("paper-supply").value === "empty" ? 4 : 0),
        ),
    );
}
function key(command) {
    if ($("mode-switch").value === "PRGM") {
        source.value =
            source.value.replace(/\bEND\s*$/, "").trimEnd() +
            "\n" +
            command +
            "\nEND\n";
        sample.value = "custom";
        status("Program entry · " + command);
        return;
    }
    present(invoke(2, 0, command));
    if (current.pending && !playing) startClock(false);
}
function commitEntry() {
    if (entry) {
        const n = entry;
        entry = "";
        key(n);
    }
}
function press(cmd, alt, code) {
    if (romImage && code !== undefined) {
        present(invoke(5, code));
        if (!playing) startClock(true);
        return;
    }
    if (cmd === "run") {
        go();
        return;
    }
    if (cmd === "step") {
        step();
        return;
    }
    if (cmd === "reset") {
        reset();
        return;
    }
    if (playing && !printingOnly) pause();
    if (cmd === "shift" || cmd === "inverse") {
        shifted = shifted === cmd ? false : cmd;
        status(shifted ? "Shift · select a function" : "Ready");
        return;
    }
    if (shifted) {
        if (shifted === "inverse")
            alt = {
                SIN: "ASIN",
                COS: "ACOS",
                TAN: "ATAN",
                LN: "EXP",
                LOG: "10^X",
            }[cmd];
        shifted = false;
        if (!alt) {
            status("Shift function unavailable");
            return;
        }
        cmd = alt;
    }
    if (prefix === "ALPHA") {
        if (cmd === "alpha") {
            const text = $("alpha-text").value;
            prefix = "";
            $("alpha-dialog").close();
            key('ALPHA "' + text.toUpperCase() + '"');
        }
        return;
    }
    if (prefix) {
        const command = prefix + " " + cmd;
        prefix = "";
        key(command);
        return;
    }
    if (["STO", "RCL", "FIX"].includes(cmd)) {
        commitEntry();
        prefix = cmd;
        status(
            cmd +
                " · select " +
                (cmd === "FIX" ? "decimal places" : "register A–J"),
        );
        return;
    }
    if (cmd === "alpha") {
        commitEntry();
        prefix = "ALPHA";
        $("alpha-text").value = "";
        $("alpha-dialog").showModal();
        $("alpha-text").focus();
        return;
    }
    if (!cmd) return;
    if (/^[0-9.]$/.test(cmd)) {
        if (
            (cmd === "." && entry.includes(".")) ||
            entry.replace(/[-.E]/g, "").length >= 10
        )
            return;
        entry += cmd === "." && !entry ? "0." : cmd;
        display(entry);
        status("Number entry");
        return;
    }
    if (cmd === "EEX") {
        if (!entry.includes("E")) entry = (entry || "1") + "E";
        display(entry);
        return;
    }
    if (cmd === "CHS" && entry) {
        if (entry.includes("E")) {
            const [a, b] = entry.split("E");
            entry = a + "E" + (b.startsWith("-") ? b.slice(1) : "-" + b);
        } else entry = entry.startsWith("-") ? entry.slice(1) : "-" + entry;
        display(entry);
        return;
    }
    if (cmd === "CLX" || cmd === "CLEAR") entry = "";
    commitEntry();
    if (cmd === "end") {
        pause();
        status("Stopped");
        return;
    }

    if (/^[A-O]$/.test(cmd)) {
        status("Use STORE or RECALL before a register");
        return;
    }
    key(cmd);
}
$("join").onclick = () => {
    joined = !joined;
    readPaper();
};
function openPaper() {
    $("paper-dialog").showModal();
    readPaper();
}
$("paper-open").onclick = openPaper;
$("inspect-slip").onclick = openPaper;
$("close").onclick = () => $("paper-dialog").close();
$("save").onclick = () => {
    const link = document.createElement("a");
    link.download = "hp9815-paper.png";
    link.href = $("roll").toDataURL();
    link.click();
};
$("run").onclick = () => guard(go);
$("step").onclick = () => guard(step);
$("reset").onclick = () => guard(reset);
$("advance").onclick = () => guard(() => present(invoke(12)));
$("paper-supply").onchange = () =>
    guard(() => {
        const waiting = current.outOfPaper;
        switches();
        if (waiting && !current.outOfPaper && current.pending)
            startClock(!printingOnly);
    });
sample.onchange = () => guard(selectDemo);
$("apply").onclick = () =>
    guard(() => {
        load(source.value);
        sample.value = "custom";
    });
$("budget").onchange = () => guard(reset);
$("mode-switch").onchange = () =>
    guard(() => {
        pause();
        switches();
        if (!romImage) {
            if ($("mode-switch").value === "PRGM") {
                $("tools").open = true;
                status("Program entry");
            } else load(source.value);
        }
    });
$("printer-switch").onchange = () => guard(switches);
for (const id of ["import", "rom"])
    $(id).onchange = async () => {
        const f = $(id).files[0];
        if (!f) return;
        try {
            if (f.size > 262144) throw Error("File exceeds 256 KiB");
            if (id === "rom") {
                load(new Uint8Array(await f.arrayBuffer()), true);
            } else {
                const s = await f.text();
                if (/^HP 9815A\s+2004 /.test(s)) budget.value = "2008";
                load(s);
                source.value = s;
            }
            sample.value = "custom";
        } catch (e) {
            status(e.message);
        } finally {
            $(id).value = "";
        }
    };
$("alpha-ok").onclick = () => guard(() => press("alpha"));
$("alpha-dialog").onclose = () => {
    prefix = "";
};
document.addEventListener("keydown", (e) => {
    if (
        !wasm ||
        e.ctrlKey ||
        e.metaKey ||
        e.altKey ||
        document.querySelector("dialog[open]")
    )
        return;
    if (
        romImage &&
        e.target.matches(".cap") &&
        ["Enter", " "].includes(e.key)
    ) {
        e.preventDefault();
        if (!e.repeat)
            guard(() => closeSwitch(e.code, Number(e.target.dataset.code)));
        return;
    }
    if (e.target.matches("textarea,input,select,button,summary,#slip")) return;
    const map = {
        Enter: "ENTER",
        Backspace: "CLX",
        Escape: "reset",
        " ": "run",
    };
    const cmd = map[e.key] ?? (/^[0-9.+*/-]$/.test(e.key) ? e.key : null);
    if (cmd) {
        e.preventDefault();
        const hit = [...byCode].find(([, btn]) => btn.dataset.cmd === cmd);
        if (e.repeat) return;
        if (romImage && hit) guard(() => closeSwitch(e.code, hit[0]));
        else guard(() => press(cmd, null, hit?.[0]));
    }
});
try {
    const response = await fetch("hp9815.wasm");
    if (!response.ok) throw Error("Build hp9815.wasm with ./build-web.sh");
    ({
        instance: { exports: wasm },
    } = await WebAssembly.instantiate(await response.arrayBuffer()));
    if (new URLSearchParams(location.search).get("demo") === "emma-dots") sample.value = "emma-dots";
    selectDemo();
    go();
} catch (e) {
    status("Startup failed · " + e.message);
}
