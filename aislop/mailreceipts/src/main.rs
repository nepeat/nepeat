use anyhow::{Context, Result};
use clap::{Args, Parser, Subcommand, ValueEnum};
use mailreceipts::{
    decide::{decide, subject_pattern},
    file,
    ledger::{self, Costs},
    pdf, sample, say, scan,
    sonnet::{
        self, Route,
        api::{Api, Credential},
        claude_code::{self, ClaudeCode},
    },
};
use rusqlite::Connection;
use serde_json::Value;
use std::{io::Read, path::PathBuf};

#[derive(Parser)]
#[command(version, about, max_term_width = 100)]
struct Given {
    #[command(subcommand)]
    command: Command,
}

#[derive(Subcommand)]
enum Command {
    /// Count the messages of a dump, and unpack it for the later steps
    Count {
        /// A name for the dump
        dump: String,
        #[arg(required = true)]
        paths: Vec<PathBuf>,
        #[arg(long, default_value_t = cores())]
        workers: usize,
    },
    /// Read a dump into the ledger
    Scan {
        /// A name for the dump
        dump: String,
        #[arg(required = true)]
        paths: Vec<PathBuf>,
        #[arg(long, default_value_t = cores())]
        workers: usize,
        /// Read it once more, with changed rules
        #[arg(long)]
        again: bool,
    },
    /// Give every message one outcome
    Decide,
    /// Ask Claude Sonnet about uncertain messages
    Ask(Asking),
    /// Ask Claude Sonnet for a second opinion on messages the rules decided
    Check {
        side: Side,
        #[command(flatten)]
        asking: Asking,
    },
    /// Save a local rule, then decide again
    Rule {
        /// An address, or @domain
        sender: String,
        #[arg(value_parser = ["receipt", "not_receipt", "needs_visit"])]
        outcome: String,
        /// A regular expression
        #[arg(long, default_value = "")]
        subject: String,
        #[arg(long)]
        why: String,
    },
    /// Write the files to send
    Prepare {
        #[arg(long, default_value_t = cores().min(8))]
        workers: usize,
    },
    /// Read answers of the papers list tool from standard input, as JSON
    Papers,
    /// The next files to send
    Next {
        #[arg(short, default_value_t = 20)]
        n: usize,
        #[arg(long)]
        pilot: bool,
    },
    /// Send one file, with the address and the header of papers on standard input
    Send { document: i64, upload: String },
    /// Note the paper of an upload
    Settle { document: i64, paper: Option<String> },
    /// What the emails of sent files say
    Filed,
    /// Copy random messages out to check
    Sample {
        #[arg(long, default_value_t = 50)]
        each: usize,
        #[arg(long, default_value_t = 1)]
        seed: i64,
    },
    /// Note the check of a sampled message
    Mark {
        message: i64,
        #[arg(value_parser = ["right", "wrong"])]
        verdict: String,
        #[arg(long, default_value = "")]
        note: String,
    },
    /// Error rates of the sample
    Rates,
    /// Write the follow-up lists
    Lists,
    /// Counts per dump and outcome
    Status,
    /// What the outcomes mean
    Outcomes,
    #[command(hide = true)]
    ReadPdf,
}

#[derive(Args)]
struct Asking {
    /// Who answers: the API, or Claude Code with a subscription
    #[arg(long, value_enum, default_value = "api")]
    by: By,
    /// The sign-in of the ant command line tool that pays for the API. Without it ANTHROPIC_API_KEY pays if it is set,
    /// and else the profile "mailreceipts"
    #[arg(long, env = "MAILRECEIPTS_PROFILE")]
    profile: Option<String>,
    /// Stop when the calls in the ledger have cost this many dollars
    #[arg(long)]
    limit: Option<f64>,
    /// Messages in one call
    #[arg(long, default_value_t = 10)]
    batch: usize,
    /// Minutes between tries at the usage limit of the subscription, 0 to stop there
    #[arg(long, default_value_t = 0)]
    wait: u64,
    /// Ask about this many messages at most
    #[arg(long)]
    most: Option<usize>,
    /// Calls at the same time: 32 to the API, 3 of Claude Code
    #[arg(long)]
    workers: Option<usize>,
}

impl Asking {
    fn run(self, db: &Connection, ask: impl Fn(&dyn Route, &sonnet::Options) -> Result<()>) -> Result<()> {
        let options = |workers: usize| sonnet::Options {
            batch: self.batch,
            wait: self.wait,
            most: self.most,
            limit: self.limit,
            workers: self.workers.unwrap_or(workers),
        };
        match self.by {
            By::Api => {
                let api = Api::new(Credential::choose(self.profile.clone()), Costs::of(db)?);
                say(&api.signed_in()?);
                ask(&api, &options(32))
            }
            By::ClaudeCode => {
                let kind = claude_code::signed_in()?;
                say(&format!("Claude Code is signed in with a {kind} subscription"));
                ask(&ClaudeCode, &options(3))
            }
        }
    }
}

#[derive(Clone, Copy, ValueEnum)]
enum Side {
    Accepted,
    Rejected,
}

#[derive(Clone, Copy, ValueEnum)]
enum By {
    Api,
    ClaudeCode,
}

fn cores() -> usize {
    std::thread::available_parallelism().map_or(4, |cores| cores.get().saturating_sub(3).max(2))
}

fn input() -> Result<String> {
    let mut text = String::new();
    std::io::stdin().read_to_string(&mut text)?;
    Ok(text)
}

fn main() -> Result<()> {
    let given = Given::parse().command;
    match &given {
        Command::ReadPdf => pdf::child(),
        Command::Outcomes => {
            for (name, meaning) in ledger::OUTCOMES {
                println!("{name:13}{meaning}");
            }
            return Ok(());
        }
        _ => {}
    }
    let db = ledger::connect()?;
    let mut answer: Option<Value> = None;
    match given {
        Command::Count { dump, paths, workers } => scan::count(&db, &dump, &paths, workers)?,
        Command::Scan {
            dump,
            paths,
            workers,
            again,
        } => {
            if again {
                scan::again(&db, &dump)?;
            }
            scan::scan(&db, &dump, &paths, workers)?;
        }
        Command::Decide => decide(&db)?,
        Command::Ask(asking) => asking.run(&db, |route, options| sonnet::ask(&db, route, options))?,
        Command::Check { side, asking } => {
            let side = match side {
                Side::Accepted => sonnet::Side::Accepted,
                Side::Rejected => sonnet::Side::Rejected,
            };
            asking.run(&db, |route, options| sonnet::check_side(&db, route, options, side))?;
        }
        Command::Rule {
            sender,
            outcome,
            subject,
            why,
        } => {
            subject_pattern(&subject).context("The subject is not a regular expression")?;
            db.execute(
                "INSERT OR REPLACE INTO rules (sender, subject, outcome, why) VALUES (?, ?, ?, ?)",
                (sender.to_lowercase(), subject, outcome, why),
            )?;
            decide(&db)?;
        }
        Command::Prepare { workers } => file::prepare(&db, workers)?,
        Command::Papers => file::papers(&db, &serde_json::from_str::<Vec<Value>>(&input()?)?)?,
        Command::Next { n, pilot } => answer = Some(file::following(&db, n, pilot)?),
        Command::Send { document, upload } => file::send(&db, document, &upload, &input()?)?,
        Command::Settle { document, paper } => file::settle(&db, document, paper.as_deref())?,
        Command::Filed => answer = Some(file::filed(&db)?),
        Command::Sample { each, seed } => {
            sample::sample(&db, each, seed, cores())?;
            answer = Some(sample::rates(&db)?);
        }
        Command::Mark { message, verdict, note } => sample::mark(&db, message, &verdict, &note)?,
        Command::Rates => answer = Some(sample::rates(&db)?),
        Command::Lists => answer = Some(file::lists(&db)?),
        Command::Status => {}
        Command::Outcomes | Command::ReadPdf => unreachable!("handled above"),
    }
    let answer = answer.map_or_else(|| ledger::totals(&db), Ok)?;
    println!("{}", serde_json::to_string_pretty(&answer)?);
    Ok(())
}
