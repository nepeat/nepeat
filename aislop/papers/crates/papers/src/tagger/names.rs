//! Names that papers already knows, found again on a new paper. The reader misreads letters, and the same company writes
//! itself with and without a comma before LLC. Only names that are written the same way are joined without a model.

use super::rules::Paper;
use crate::wire::{Field, Known, SONNET, Tagged, ToTag};
use serde_json::{Value, json};
use std::collections::{BTreeMap, HashSet};

pub(crate) const FIELDS: [Field; 3] = [Field::Sender, Field::Maker, Field::Model];

/// The most names of one field that the model is shown, and the most rows for one of them.
const LISTED: usize = 5;
const SPOTS: usize = 3;

/// How far one name is from another one.
#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd)]
pub(crate) enum Likeness {
    /// Only case, spaces, punctuation or the way to write a legal ending differ.
    Same,
    /// The print has letters that no word has, such as P0int, or one of them leaves out a legal ending.
    Misread,
    /// Letters that only look alike, another one in a long word, or more words behind it. It can be somebody else.
    Unclear,
    Other,
}

/// A mistake that no reader explains, and one that it can have made, but that also makes another word.
const HARD: u32 = 1024;
const VAGUE: u32 = 32;
const NEVER: u32 = HARD * 1000;

/// Letters that look alike in print. Each group has one digit at most, so a number never turns into another one.
const ALIKE: [&str; 6] = ["Oo0", "Il1|", "Ss5", "B8", "Zz2", "G6"];
const PAIRS: [([char; 2], char); 4] = [
    (['r', 'n'], 'm'),
    (['v', 'v'], 'w'),
    (['c', 'l'], 'd'),
    (['f', 'i'], 'f'),
];

/// A letter in both forms, and the group of those it looks like.
#[derive(Clone, Copy)]
struct Letter {
    c: char,
    low: char,
    alike: Option<usize>,
    /// Whether it cannot be right where it stands: a digit inside a word, an I that ends a small one, an l inside capitals.
    odd: bool,
    /// Whether the letter before it is in the same word.
    joined: bool,
}

fn row(text: &str) -> Vec<Letter> {
    let all = letters(text);
    let joined =
        |i: usize| i > 0 && i < all.len() && all[i].1 == all[i - 1].2 && all[i].0 != '-' && all[i - 1].0 != '-';
    let neighbours = |i: usize, small: bool| {
        let is = |c: char| {
            if small { c.is_alphabetic() } else { c.is_uppercase() }
        };
        joined(i) && joined(i + 1) && is(all[i - 1].0) && is(all[i + 1].0)
    };
    let letter = |(i, &(c, ..)): (usize, &(char, usize, usize))| Letter {
        c,
        low: c.to_lowercase().next().unwrap_or(c),
        alike: ALIKE.iter().position(|group| group.contains(c)),
        odd: match c {
            'I' => joined(i) && !joined(i + 1) && all[i - 1].0.is_lowercase(),
            'l' => neighbours(i, false),
            c => (c.is_numeric() || c == '|') && neighbours(i, true),
        },
        joined: joined(i),
    };
    all.iter().enumerate().map(letter).collect()
}

fn swap(a: Letter, b: Letter) -> u32 {
    if a.low == b.low {
        0
    } else if a.alike.is_some() && a.alike == b.alike {
        if b.odd { 1 } else { VAGUE }
    } else if counts(a.c) || counts(b.c) {
        NEVER
    } else {
        HARD
    }
}

fn skip(c: char) -> u32 {
    if counts(c) { NEVER } else { HARD }
}

/// What makes another model or another branch: digits, the gap between two numbers, and a plus.
fn counts(c: char) -> bool {
    c.is_numeric() || matches!(c, '-' | '+')
}

/// The letters and digits of a text, each with the bytes it stands for. A gap between two digits stays, as "-".
fn letters(text: &str) -> Vec<(char, usize, usize)> {
    let mut out: Vec<(char, usize, usize)> = vec![];
    let mut gap = false;
    for (at, c) in text.char_indices() {
        let c = match c {
            '\u{ff01}'..='\u{ff5e}' => char::from_u32(c as u32 - 0xfee0).unwrap_or(c),
            c => c,
        };
        let end = at + text[at..].chars().next().map_or(0, char::len_utf8);
        if c == '&' {
            out.extend("and".chars().map(|c| (c, at, end)));
        } else if c.is_alphanumeric() || c == '+' || c == '|' {
            if gap && c.is_numeric() && out.last().is_some_and(|l| l.0.is_numeric()) {
                out.push(('-', at, at));
            }
            out.push((c, at, end));
        } else {
            gap = true;
            continue;
        }
        gap = false;
    }
    out
}

fn plain(text: &str) -> Vec<char> {
    letters(text).into_iter().map(|l| l.0).collect()
}

/// The cheapest way to read a name in a text, and where it begins and ends there. Unless it can stand anywhere, it is the
/// whole text.
fn align(name: &[Letter], text: &[Letter], anywhere: bool) -> (u32, usize, usize) {
    let (n, m) = (name.len(), text.len());
    let pair = |some: &[Letter], one: Letter| PAIRS.contains(&([some[0].low, some[1].low], one.low));
    let add = |(cost, from): (u32, usize), more: u32| (cost + more, from);
    let width = m + 1;
    let mut table = vec![(0, 0); (n + 1) * width];
    for j in 1..=m {
        table[j] = if anywhere {
            (0, j)
        } else {
            add(table[j - 1], skip(text[j - 1].c))
        };
    }
    for i in 1..=n {
        let (above, a) = ((i - 1) * width, name[i - 1]);
        table[i * width] = add(table[above], skip(a.c));
        for j in 1..=m {
            let b = text[j - 1];
            let mut best = add(table[above + j - 1], swap(a, b))
                .min(add(table[above + j], skip(a.c)))
                .min(add(table[i * width + j - 1], skip(b.c)));
            if i >= 2 && pair(&name[i - 2..i], b) {
                best = best.min(add(table[above - width + j - 1], VAGUE));
            }
            if j >= 2 && pair(&text[j - 2..j], a) {
                best = best.min(add(table[above + j - 2], VAGUE));
            }
            table[i * width + j] = best;
        }
    }
    let last = &table[n * width..];
    let end = if anywhere {
        let mut end = (0..=m).min_by_key(|&j| last[j].0).unwrap_or(m);
        // A misread last letter belongs to the word.
        while end < m && text[end].joined && last[end + 1].0 == last[end].0 {
            end += 1;
        }
        end
    } else {
        m
    };
    (last[end].0, last[end].1, end)
}

/// The legal ending that a word is, in one spelling.
fn ending(word: &str) -> Option<&'static str> {
    Some(match word.to_lowercase().as_str() {
        "llc" => "llc",
        "inc" | "incorporated" => "inc",
        "corp" | "corporation" => "corp",
        "co" | "company" => "co",
        "ltd" | "limited" => "ltd",
        "lp" => "lp",
        "llp" => "llp",
        "pllc" => "pllc",
        "pc" => "pc",
        "plc" => "plc",
        "na" => "na",
        "gmbh" => "gmbh",
        "ag" => "ag",
        "bv" => "bv",
        "kk" => "kk",
        _ => return None,
    })
}

/// The words of a company's name, without its legal endings, and those endings.
struct Name {
    words: Vec<String>,
    endings: Vec<&'static str>,
}

impl Name {
    fn new(text: &str) -> Self {
        // "L.L.C." and "N.A." are one word each, and 1.5 is not 15.
        let digit = |c: Option<char>| c.is_some_and(char::is_numeric);
        let mut plain = String::new();
        let mut chars = text.chars().peekable();
        while let Some(c) = chars.next() {
            match c {
                '.' if digit(plain.chars().last()) && digit(chars.peek().copied()) => plain.push(' '),
                '.' | '\'' | '’' => (),
                '&' => plain.push_str(" and "),
                c => plain.push(c),
            }
        }
        let text = plain;
        let mut words: Vec<String> = text
            .split(|c: char| !(c.is_alphanumeric() || matches!(c, '+' | '|')))
            .filter(|w| !w.is_empty())
            .map(str::to_owned)
            .collect();
        let mut endings = vec![];
        while words.len() > 1
            && let Some(found) = words.last().and_then(|w| ending(w))
        {
            endings.push(found);
            words.pop();
        }
        if words.len() > 1 && words[0].eq_ignore_ascii_case("the") {
            words.remove(0);
        }
        endings.reverse();
        Self { words, endings }
    }

    fn core(&self) -> Vec<char> {
        plain(&self.words.join(" "))
    }

    fn may_be(&self, other: &Self) -> bool {
        let within = |a: &Self, b: &Self| a.endings.iter().all(|e| b.endings.contains(e));
        within(self, other) || within(other, self)
    }
}

/// Two names with the same key are the same one.
fn key(field: Field, value: &str) -> String {
    let low = |letters: Vec<char>| -> String { letters.into_iter().flat_map(char::to_lowercase).collect() };
    if field == Field::Model {
        return low(plain(value));
    }
    let name = Name::new(value);
    format!("{}|{}", low(name.core()), name.endings.join(" "))
}

/// A small letter l in a word of capitals is an I.
fn in_the_case_of(printed: &str, name: &str) -> String {
    let count = |f: fn(char) -> bool| printed.chars().filter(|c| f(*c)).count();
    if count(char::is_uppercase) > count(char::is_lowercase) {
        name.to_uppercase()
    } else {
        name.to_owned()
    }
}

/// What it costs to take the print for the name.
fn apart(printed: &str, name: &str) -> u32 {
    let (x, y) = (in_the_case_of(name, printed), in_the_case_of(printed, name));
    align(&row(&y), &row(&x), false).0
}

/// Compares what a paper prints with a name.
pub(crate) fn compare(field: Field, printed: &str, name: &str) -> Likeness {
    if key(field, printed) == key(field, name) {
        return Likeness::Same;
    }
    if field == Field::Model {
        // S10 and 510 can both be models.
        return if apart(printed, name) < HARD {
            Likeness::Unclear
        } else {
            Likeness::Other
        };
    }
    let (a, b) = (Name::new(printed), Name::new(name));
    if a.words.is_empty() || b.words.is_empty() || !a.may_be(&b) {
        return Likeness::Other;
    }
    match apart(&a.words.join(" "), &b.words.join(" ")) {
        ..VAGUE => return Likeness::Misread,
        VAGUE..HARD => return Likeness::Unclear,
        _ => (),
    }
    let near = |(x, y): (&String, &String)| {
        let cost = apart(x, y);
        cost < HARD || cost < 2 * HARD && x.chars().count().min(y.chars().count()) >= 6
    };
    if a.words.len() == b.words.len() && a.words.iter().zip(&b.words).all(near) {
        return Likeness::Unclear;
    }
    let (short, long) = if a.words.len() < b.words.len() {
        (&a, &b)
    } else {
        (&b, &a)
    };
    let begins = short.words.len() < long.words.len()
        && short.core().len() >= 5
        && short.words.iter().zip(&long.words).all(|(x, y)| apart(x, y) < HARD);
    if begins { Likeness::Unclear } else { Likeness::Other }
}

/// One entry for each name, in the spelling that a person chose, or else in the most frequent one.
pub(crate) fn groups(known: &[Known]) -> Vec<Known> {
    let mut groups: BTreeMap<(Field, String), Vec<&Known>> = BTreeMap::new();
    for one in known {
        groups
            .entry((one.field, key(one.field, &one.name)))
            .or_default()
            .push(one);
    }
    let shouts = |name: &str| !name.chars().any(char::is_lowercase);
    groups
        .into_values()
        .map(|same| {
            let best = same.iter().max_by(|a, b| {
                let rank = |k: &Known| (k.confirmed, k.papers, !shouts(&k.name));
                rank(a).cmp(&rank(b)).then_with(|| b.name.cmp(&a.name))
            });
            let mut kinds: Vec<String> = same.iter().flat_map(|k| k.kinds.clone()).collect();
            kinds.sort_unstable();
            kinds.dedup();
            Known {
                field: same[0].field,
                name: best.map(|k| k.name.clone()).unwrap_or_default(),
                papers: same.iter().map(|k| k.papers).sum(),
                confirmed: same.iter().any(|k| k.confirmed),
                kinds,
            }
        })
        .collect()
}

/// Where a known name stands on the paper, and how it is printed there.
struct Spot {
    row: usize,
    text: String,
    /// The name that seems to stand there, when it is a longer one.
    longer: Option<String>,
    likeness: Likeness,
}

pub(super) struct Listed {
    known: Known,
    spots: Vec<Spot>,
}

/// Words behind a name that are not a part of it.
const NO_NAME: [&str; 6] = ["account", "bill", "invoice", "page", "receipt", "statement"];

/// Whether a name has its cell for itself, apart from what a comma, a colon or a dash keeps away, and the longer name that it
/// is a part of there, as in Harbor Bank Trust for Harbor Bank.
fn around(line: &str, start: usize, end: usize) -> (bool, Option<String>) {
    let from = line[..start].rfind("  ").map_or(0, |at| at + 2);
    let to = line[end..].find("  ").map_or(line.len(), |at| end + at);
    let (before, behind) = (&line[from..start], &line[end..to]);
    let part = before.rfind([',', ':', ';', '|']).map_or(0, |at| at + 1);
    let before = &before[before.rfind(" - ").map_or(part, |at| part.max(at + 3))..];
    let behind = &behind[..behind.find([',', ':', ';', '|', '.']).unwrap_or(behind.len())];
    let dash = [" - ", " – ", " — "].iter().filter_map(|dash| behind.find(dash)).min();
    let behind = &behind[..dash.unwrap_or(behind.len())];
    let next = behind.split_whitespace().next().unwrap_or_default().to_lowercase();
    let ends = next.is_empty() || !behind.starts_with(' ') && !next.contains(char::is_alphanumeric);
    let ends = ends || NO_NAME.contains(&next.as_str()) || ending(&next).is_some();
    let last = behind.split_whitespace().nth(1).is_none();
    let alone = ends
        && (last || !NO_NAME.contains(&next.as_str()))
        && matches!(before.trim().to_lowercase().as_str(), "" | "the");

    let link = |w: &str| ["of", "and", "&", "the"].contains(&w);
    let name = |w: &str| {
        let first = w.chars().next();
        first.is_some_and(char::is_uppercase) || first.is_some_and(char::is_numeric) && w.ends_with(char::is_alphabetic)
    };
    let mut words: Vec<&str> = if ends {
        vec![]
    } else {
        behind.split_whitespace().collect()
    };
    words.truncate(words.iter().position(|w| !link(w) && !name(w)).unwrap_or(words.len()));
    while words.last().is_some_and(|w| link(w)) {
        words.pop();
    }
    // A name in the middle of a sentence is only spoken of.
    let leads = before.split_whitespace().all(|w| link(w) || name(w));
    let longer = (leads && (!words.is_empty() || !before.trim().is_empty())).then(|| {
        let gap = if words.is_empty() || !behind.starts_with(' ') {
            ""
        } else {
            " "
        };
        format!("{}{}{gap}{}", before.trim_start(), &line[start..end], words.join(" "))
    });
    (alone, longer)
}

/// Where the name stands in this row, with the legal ending behind it, and what is around it.
fn spot(known: &Known, line: &str) -> Option<(String, bool, Option<String>)> {
    let is_model = known.field == Field::Model;
    let name = if is_model {
        known.name.clone()
    } else {
        Name::new(&known.name).words.join(" ")
    };
    let wanted = row(&name);
    if wanted.len() < 2 {
        return None;
    }
    let (here, text) = (letters(line), row(line));
    if here.len() != text.len() {
        return None;
    }
    let (cost, from, to) = align(&wanted, &text, true).min(align(&row(&name.to_uppercase()), &text, true));
    let most = match wanted.len() {
        _ if is_model => 0,
        ..6 => 0,
        6..14 => 1,
        _ => 2,
    };
    if from >= to || cost >= (most + 1) * HARD {
        return None;
    }
    let (start, mut end) = (here[from].1, here[to - 1].2);
    // The reader loses spaces, but "IRS" does not stand in "first", nor one model in a longer one.
    let letter = |c: &char| c.is_alphanumeric() || *c == '+';
    let before = line[..start].chars().rev().take_while(letter).count();
    let behind: String = line[end..].chars().take_while(letter).collect();
    let joined = |left: usize| left == 0 || left >= 3 && wanted.len() >= 10 && !is_model;
    let print = &line[start..end];
    let scattered = wanted.len() < 6 && print.split_whitespace().count() != name.split_whitespace().count();
    if !joined(before) || !joined(behind.chars().count()) || scattered || wanted.len() < 4 && print != name {
        return None;
    }
    if is_model {
        let mut next = line[end..].chars();
        if !next.next().is_none_or(char::is_whitespace) && next.next().is_some_and(char::is_alphanumeric) {
            return None;
        }
        return Some((print.to_owned(), true, None));
    }
    if behind.is_empty() {
        for word in line[end..].split_inclusive(' ').take(4) {
            let bare: String = word.chars().filter(|c| c.is_alphanumeric()).collect();
            if !bare.is_empty() && ending(&bare).is_none() {
                break;
            }
            end += word.len();
        }
    }
    let print = line[start..end].trim_end_matches([' ', ',', '-', ':', ';']);
    let (alone, longer) = around(line, start, start + print.len());
    let longer = longer.filter(|longer| {
        known.field == Field::Sender
            && longer.split_whitespace().count() <= 7
            && crate::records::check(known.field, longer).is_ok()
            && key(known.field, longer) != key(known.field, print)
    });
    Some((print.to_owned(), alone, longer))
}

/// Known names that stand in these rows, the best ones first. A name that only looks like one of them is left out.
pub(super) fn listed(paper: &ToTag, rows: &[String]) -> Vec<Listed> {
    let fold = |text: &str| -> Vec<char> {
        let low = |c: char| match c.to_ascii_lowercase() {
            '0' => 'o',
            '1' | 'i' | '|' => 'l',
            '5' => 's',
            '8' => 'b',
            '2' => 'z',
            '6' => 'g',
            c => c,
        };
        plain(text).into_iter().map(low).collect()
    };
    let folded: Vec<Vec<char>> = rows.iter().map(|row| fold(row)).collect();
    let grams: Vec<HashSet<&[char]>> = folded.iter().map(|row| row.windows(3).collect()).collect();
    let page = Paper::new(paper);
    let mut all = vec![];
    let known = groups(&paper.known);
    let keys: HashSet<(Field, String)> = known.iter().map(|k| (k.field, key(k.field, &k.name))).collect();
    for known in known {
        let own = fold(&Name::new(&known.name).words.join(" "));
        let mut spots = vec![];
        for (i, row) in rows.iter().enumerate() {
            let shared = own.windows(3).filter(|gram| grams[i].contains(gram)).count();
            let near = if own.len() < 6 {
                !own.is_empty() && folded[i].windows(own.len()).any(|some| some == own)
            } else {
                shared * 2 >= own.len() - 2
            };
            let found = near.then(|| spot(&known, row)).flatten();
            // A short form has a row for itself.
            let short = || {
                let row = row.trim();
                (known.field != Field::Model && shared > 0 && row.len() < known.name.len())
                    .then(|| (row.to_owned(), true, None))
            };
            let Some((text, alone, longer)) = found.or_else(short) else {
                continue;
            };
            let mut likeness = compare(known.field, &text, &known.name);
            // The paper prints exactly another name that is known too.
            if likeness != Likeness::Same && keys.contains(&(known.field, key(known.field, &text))) {
                continue;
            }
            // The next row can go on too: "Trust Company".
            let below = rows.get(i + 1).map(|row| Name::new(row));
            let goes_on = row.trim_end().ends_with(&text)
                && below.is_some_and(|b| b.words.len() <= 2 && !b.endings.is_empty() && likeness != Likeness::Same);
            if longer.is_some() || goes_on || !alone && likeness != Likeness::Same {
                likeness = likeness.max(Likeness::Unclear);
            }
            // The one a letter is sent to did not write it.
            let reader = known.field == Field::Sender && page.is_addressed_to(&text, None);
            if likeness != Likeness::Other && !reader {
                spots.push(Spot {
                    row: i + 1,
                    text,
                    longer,
                    likeness,
                });
            }
        }
        if !spots.is_empty() {
            all.push(Listed { known, spots });
        }
    }
    all.sort_by_key(|l| {
        (
            l.known.field,
            !l.known.confirmed,
            l.spots[0].row,
            u32::MAX - l.known.papers,
        )
    });
    let mut counts = BTreeMap::<Field, usize>::new();
    all.retain(|l| {
        let count = counts.entry(l.known.field).or_default();
        *count += 1;
        *count <= LISTED
    });
    all
}

/// The list as the model gets it.
pub(super) fn shown(listed: &[Listed]) -> Value {
    listed
        .iter()
        .map(|l| {
            let mut one = json!({
                "field":l.known.field.name(), "name":l.known.name, "papers":l.known.papers, "kinds":l.known.kinds,
                "stands":l.spots.iter().take(SPOTS).map(|s| json!({"row":s.row,"text":s.text})).collect::<Value>(),
            });
            if l.known.confirmed {
                one["confirmed"] = json!(true);
            }
            one
        })
        .collect()
}

/// A listed name that the model chose, and how the paper prints it.
pub(super) struct Pick {
    field: Field,
    printed: String,
    /// What else it can be.
    name: String,
    likeness: Likeness,
    /// Whether the listed name itself stands there.
    exact: bool,
}

/// Puts what the paper prints in place of the listed names in the answer, so that it is checked like any other value.
pub(super) fn picks(paper: &ToTag, listed: &[Listed], answer: &mut Value) -> Vec<Pick> {
    let page = Paper::new(paper);
    let mut picks = vec![];
    for field in FIELDS {
        let Some(value) = answer[field.name()].as_str().map(str::to_owned) else {
            continue;
        };
        let wanted = key(field, &value);
        let chosen = listed
            .iter()
            .find(|l| l.known.field == field && key(field, &l.known.name) == wanted);
        let Some((known, spot)) = chosen.and_then(|l| Some((&l.known, l.spots.iter().min_by_key(|s| s.likeness)?)))
        else {
            continue;
        };
        // What stands on the paper stays as it is. As a sender it can still be only a part of the name there.
        if page.locate(field, &value).is_some() {
            if field == Field::Sender
                && let Some(longer) = &spot.longer
            {
                picks.push(Pick {
                    field,
                    printed: value,
                    name: longer.clone(),
                    likeness: Likeness::Unclear,
                    exact: true,
                });
            }
            continue;
        }
        let print = spot.longer.as_ref().unwrap_or(&spot.text);
        // The paper can mean either of two companies.
        let own = Name::new(&known.name);
        let twin = paper.known.iter().any(|k| {
            let other = Name::new(&k.name);
            k.field == field
                && compare(field, &spot.text, &k.name) <= Likeness::Misread
                && (!own.may_be(&other) || key(field, &own.words.join(" ")) != key(field, &other.words.join(" ")))
        });
        answer[field.name()] = json!(print);
        picks.push(Pick {
            field,
            printed: print.clone(),
            name: known.name.clone(),
            likeness: if twin { Likeness::Unclear } else { spot.likeness },
            exact: false,
        });
    }
    picks
}

fn doubt(tagged: &mut Tagged, at: usize, name: String) {
    let guess = &mut tagged.guesses[at];
    guess.sure = guess.sure.min(0.5);
    tagged.choices.push((guess.field, name));
}

/// Gives the names of the answer the spelling that papers has for them. One that is not clear keeps what the paper prints
/// and becomes a question with both. Sonnet saw the picture, so there its own reading stays and the print is the other choice.
pub(super) fn settle(paper: &ToTag, tagged: &mut Tagged, picks: &[Pick], listed: Option<&[Listed]>) {
    let saw = tagged.by.name == SONNET;
    let known = groups(&paper.known);
    for at in 0..tagged.guesses.len() {
        let guess = &mut tagged.guesses[at];
        let field = guess.field;
        let Some(value) = guess.value.clone().filter(|_| FIELDS.contains(&field)) else {
            continue;
        };
        if let Some(pick) = picks.iter().find(|p| p.field == field && p.printed == value) {
            if pick.likeness != Likeness::Unclear {
                guess.value = Some(pick.name.clone());
            } else if saw && !pick.exact {
                guess.value = Some(pick.name.clone());
                doubt(tagged, at, value);
            } else {
                doubt(tagged, at, pick.name.clone());
            }
            continue;
        }
        let wanted = key(field, &value);
        if let Some(same) = known.iter().find(|k| k.field == field && key(field, &k.name) == wanted) {
            guess.value = Some(same.name.clone());
        } else if let Some(listed) = listed
            && let Some(name) = unseen(&known, listed, field, &value)
        {
            doubt(tagged, at, name);
        }
    }
}

/// A known name that the answer looks like, and that the model was not shown.
pub(super) fn unseen(known: &[Known], listed: &[Listed], field: Field, value: &str) -> Option<String> {
    let near = |k: &&Known| k.field == field && compare(field, value, &k.name) == Likeness::Misread;
    let mut near = known.iter().filter(near);
    let one = near.next().filter(|_| near.next().is_none())?;
    let shown = listed
        .iter()
        .any(|l| l.known.field == field && l.known.name == one.name);
    (!shown).then(|| one.name.clone())
}

#[cfg(test)]
mod tests;
