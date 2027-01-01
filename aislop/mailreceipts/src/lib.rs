//! Finds the receipts in Gmail Takeout mail and files them in papers. See the README.

pub mod decide;
pub mod dumps;
pub mod file;
pub mod judge;
pub mod ledger;
pub mod mail;
pub mod order;
pub mod pdf;
pub mod print;
mod process;
pub mod sample;
pub mod scan;
pub mod sonnet;

/// Progress goes to standard error and holds counts only.
pub fn say(text: &str) {
    eprintln!("{text}");
}
