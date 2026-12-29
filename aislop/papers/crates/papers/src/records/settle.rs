//! Brings one document up to date. Every step looks first whether it is done already, so it can start again at any point.

use super::{PICTURES_AT_ONCE, READ, Records, SETTLE, TAGGED_PAGES, store, whole_text};
use crate::{
    paperless::{Document, Trouble, answer},
    wire::{Field, Read, State, Tagged, ToTag},
};
use axum::body::Bytes;
use job_queue::Outcome;
use page_reader::{Look, MEDIA_TYPES};
use std::collections::BTreeMap;
use store::{Filed, Reading};

/// The most text pages in one call to the reader.
const PAGES_AT_ONCE: u32 = 100;
/// How often a person can be faster before the job starts again later.
const MOST_CHANGES: usize = 5;

impl Records {
    pub(super) async fn settle(&self, id: i32) -> Result<(), Trouble> {
        let Some(document) = self.paperless.document(id).await? else {
            self.store.gone(id).await?;
            return Ok(());
        };
        let about = self.paperless.metadata(id).await?;
        let ours = MEDIA_TYPES.contains(&about.original_mime_type.as_str());
        let paper = self.store.paper(&about.original_checksum).await?;
        let mut filed = self.store.filed(id, paper).await?;

        let mut reading = self.store.reading(paper, false).await?;
        if reading.is_none() {
            let file = self.original(id, ours).await?;
            let look = self.look(&file).await?;
            if look.pictures.len() <= PICTURES_AT_ONCE {
                reading = Some(self.read(paper, &file, &look).await?);
            }
        }
        if !reading.as_ref().is_some_and(|r| r.finished) {
            self.queue.ensure(READ, &id.to_string()).await?;
        }
        // A long file gets its name as soon as its first pages are read. That job asks for this one again.
        let Some(reading) = reading.filter(|r| r.finished || r.ready >= TAGGED_PAGES) else {
            return Ok(self.store.settled(id, &document.modified).await?);
        };
        if !self.store.is_tagged(reading.id).await? {
            let paper = ToTag {
                pages: self.store.pages(reading.id, TAGGED_PAGES).await?,
                total: reading.total,
                arrived: self.store.arrived(paper).await?,
            };
            let sent = self.http.post(format!("{}/tag", self.tagger)).json(&paper).send().await;
            let tagged: Tagged = understood("the tagger", answer("the tagger", sent).await?).await?;
            self.store.add_guesses(reading.id, &tagged).await?;
        }
        let mut settled = None;
        for _ in 0..MOST_CHANGES {
            // Reading takes a while, and a person may have changed something since.
            let Some(mut document) = self.paperless.document(id).await? else {
                self.store.gone(id).await?;
                return Ok(());
            };
            if !ours {
                // Paperless read this one by itself and guessed a date, which nobody said.
                let date = document.values.get(&Field::Date).cloned();
                document.first.extend(date.map(|date| (Field::Date, date)));
            }
            filed = self.store.filed(id, paper).await?;
            settled = self
                .settle_values(id, paper, &document, &filed)
                .await?
                .map(|modified| (document, modified));
            if settled.is_some() {
                break;
            }
        }
        let (document, modified) =
            settled.ok_or_else(|| Trouble::Failed("the document changes all the time in Paperless".into()))?;
        if reading.finished
            && !self
                .settle_text(id, paper, &document, &reading, filed.written_text.as_deref(), ours)
                .await?
        {
            return Err(Trouble::Failed(
                "Paperless was asked to take the new text and has not done it yet".into(),
            ));
        }
        Ok(self.store.settled(id, &modified).await?)
    }

    /// Paperless has our newest text, unless a person wrote a text of their own there. Returns whether that is so already.
    async fn settle_text(
        &self,
        id: i32,
        paper: i64,
        document: &Document,
        reading: &Reading,
        written: Option<&str>,
        ours: bool,
    ) -> Result<bool, Trouble> {
        let text = whole_text(&self.store.pages(reading.id, u32::MAX).await?);
        let there = document.text.trim();
        let now = store::sha256(there.as_bytes());
        if there == text {
            if written != Some(&now) {
                self.store.wrote_text(id, &now).await?;
            }
            return Ok(true);
        }
        if written.is_some_and(|written| written != now) {
            if self.store.corrected_text(paper).await?.as_deref() != Some(there) {
                self.store
                    .correct(paper, "text", Some(there), None, "paperless")
                    .await?;
            }
            return Ok(true);
        }
        if ours {
            // The plugin fetches the text, and the next look sees whether it arrived.
            self.paperless.reprocess(id).await?;
            return Ok(false);
        }
        self.paperless.write_text(id, &text).await?;
        self.store.wrote_text(id, &store::sha256(text.as_bytes())).await?;
        Ok(true)
    }

    /// Writes what we guess and what people said. Returns when Paperless last changed the document, or nothing when a
    /// person was faster and has to be heard first.
    async fn settle_values(
        &self,
        id: i32,
        paper: i64,
        document: &Document,
        filed: &Filed,
    ) -> Result<Option<String>, Trouble> {
        let Filed { asked, written, .. } = filed;
        let guesses = self.store.guesses(paper).await?.map(|g| g.1).unwrap_or_default();
        // Of what is not there only the date is told, because Paperless shows one in any case.
        let mut wanted: BTreeMap<Field, Option<String>> = guesses
            .into_iter()
            .filter(|g| g.state == State::Found || g.field == Field::Date)
            .map(|g| (g.field, g.value.filter(|_| g.state == State::Found)))
            .collect();
        for (field, said) in self.store.corrections(paper).await? {
            wanted.insert(field, said.value);
        }
        // Whatever is neither ours nor Paperless' own first value was put there by a person.
        for field in Field::ALL {
            let there = document.values.get(&field);
            let before = written.get(&field).or_else(|| {
                if written.is_empty() {
                    document.first.get(&field)
                } else {
                    None
                }
            });
            let wants = wanted.get(&field).and_then(|w| w.as_ref());
            if there != before && there != wants {
                self.store
                    .correct(paper, field.name(), there.map(String::as_str), None, "paperless")
                    .await?;
                wanted.insert(field, there.cloned());
            }
        }
        // Paperless keeps some values in a form of its own. Asking for the same again would never end.
        let taken = |field: &Field, value: &Option<String>| {
            let there = document.values.get(field);
            there == value.as_ref() || (asked.get(field) == Some(value) && there == written.get(field))
        };
        let change: BTreeMap<_, _> = wanted
            .iter()
            .filter(|(field, value)| !taken(field, value))
            .map(|(f, v)| (*f, v.clone()))
            .collect();
        if change.is_empty() {
            if document.values != *written || wanted != *asked {
                self.store.wrote(id, &wanted, &document.values).await?;
            }
            return Ok(Some(document.modified.clone()));
        }
        let Some(after) = self.paperless.write(id, document, &change).await? else {
            return Ok(None);
        };
        let left = as_we_left_it(&document.values, &change, &after.values);
        self.store.wrote(id, &wanted, &left).await?;
        Ok((left == after.values).then_some(after.modified))
    }

    /// Reads the next pages of a long file and then lets others go first.
    pub(super) async fn read_a_part(&self, id: i32) -> Result<Outcome, Trouble> {
        let Some(paper) = self.store.paper_of(id).await? else {
            return Ok(Outcome::Done);
        };
        let reading = self.store.reading(paper, false).await?;
        if reading.as_ref().is_some_and(|r| r.finished) {
            self.file.lock().await.take();
            self.queue.add(SETTLE, &id.to_string()).await?;
            return Ok(Outcome::Done);
        }
        let mut held = self.file.lock().await;
        let file = match &*held {
            Some((of, file)) if *of == id => file.clone(),
            _ => {
                let about = self.paperless.metadata(id).await?;
                let file = self
                    .original(id, MEDIA_TYPES.contains(&about.original_mime_type.as_str()))
                    .await?;
                held.insert((id, file)).1.clone()
            }
        };
        let look = self.look(&file).await?;
        let from = reading.as_ref().map_or(0, |r| r.ready) + 1;
        let read = self.read_pages(&file, from, last_page(&look, from)).await?;
        self.store
            .add_pages(paper, reading.as_ref().map(|r| r.id), &read)
            .await?;
        if reading.as_ref().is_none_or(|r| r.ready < TAGGED_PAGES) {
            self.queue.add(SETTLE, &id.to_string()).await?;
        }
        Ok(Outcome::More)
    }

    /// Our reader takes pictures and PDFs. Of everything else Paperless makes a PDF.
    async fn original(&self, id: i32, ours: bool) -> Result<Bytes, Trouble> {
        self.paperless.file(id, ours).await.map(Bytes::from)
    }

    pub(super) async fn look(&self, file: &Bytes) -> Result<Look, Trouble> {
        let sent = self
            .http
            .post(format!("{}/look", self.reader))
            .body(file.clone())
            .send()
            .await;
        understood("the reader", answer("the reader", sent).await?).await
    }

    /// Reads a whole file at once and keeps the reading.
    pub(super) async fn read(&self, paper: i64, file: &Bytes, look: &Look) -> Result<Reading, Trouble> {
        let mut reading: Option<Reading> = None;
        let mut from = 1;
        while from <= look.pages {
            let to = last_page(look, from);
            let read = self.read_pages(file, from, to).await?;
            self.store.add_pages(paper, reading.map(|r| r.id), &read).await?;
            reading = self.store.reading(paper, false).await?;
            from = to + 1;
        }
        reading.ok_or_else(|| Trouble::Failed("the file has no pages".into()))
    }

    async fn read_pages(&self, file: &Bytes, from: u32, to: u32) -> Result<Read, Trouble> {
        let url = format!("{}/read?from={from}&to={to}", self.reader);
        let sent = self.http.post(url).body(file.clone()).send().await;
        understood("the reader", answer("the reader", sent).await?).await
    }
}

/// The values after our change. What Paperless shows beyond that was changed by a person in the same moment.
fn as_we_left_it(
    before: &BTreeMap<Field, String>,
    change: &BTreeMap<Field, Option<String>>,
    after: &BTreeMap<Field, String>,
) -> BTreeMap<Field, String> {
    let plain = |value: &str| value.split_whitespace().collect::<Vec<_>>().join(" ").to_lowercase();
    // Paperless takes a sender that it knows in other letters, and cuts what is too long.
    let same = |ours: &str, there: &str| {
        let (ours, there) = (plain(ours), plain(there));
        ours == there || there.chars().count() > 100 && ours.starts_with(&there)
    };
    let left = Field::ALL.into_iter().filter_map(|field| {
        let ours = change
            .get(&field)
            .map_or_else(|| before.get(&field), |value| value.as_ref())?;
        let there = after.get(&field).filter(|there| same(ours, there));
        Some((field, there.unwrap_or(ours).clone()))
    });
    left.collect()
}

async fn understood<T: serde::de::DeserializeOwned>(who: &str, answer: reqwest::Response) -> Result<T, Trouble> {
    answer
        .json()
        .await
        .map_err(|error| Trouble::Failed(format!("the answer of {who} was not understood: {error}")))
}

/// Where a part that begins with this page ends: before it has too many pictures.
fn last_page(look: &Look, from: u32) -> u32 {
    let next = look.pictures.iter().filter(|&&n| n >= from).nth(PICTURES_AT_ONCE);
    next.map_or(look.pages, |n| n - 1).min(from + PAGES_AT_ONCE - 1)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_change_that_is_not_ours_is_not_taken_for_ours() {
        let values = |all: &[(Field, &str)]| {
            all.iter()
                .map(|(f, v)| (*f, (*v).to_owned()))
                .collect::<BTreeMap<_, _>>()
        };
        let before = values(&[
            (Field::Title, "scan-1"),
            (Field::Date, "2026-12-28"),
            (Field::Kind, "Bill"),
        ]);
        let change = BTreeMap::from([
            (Field::Title, Some("Dental cleaning".into())),
            (Field::Sender, Some("MOSSFOOT  Veterinary".into())),
            (Field::Kind, None),
        ]);
        let ours = values(&[
            (Field::Title, "Dental cleaning"),
            (Field::Date, "2026-12-28"),
            (Field::Sender, "Mossfoot Veterinary"),
        ]);
        assert_eq!(as_we_left_it(&before, &change, &ours), ours);
        // A person changed a value that we wrote, one that we left alone, and one that we took away.
        let theirs = values(&[
            (Field::Title, "Biscuit's teeth"),
            (Field::Date, "2026-12-17"),
            (Field::Sender, "Mossfoot Veterinary"),
            (Field::Kind, "Receipt"),
        ]);
        assert_eq!(as_we_left_it(&before, &change, &theirs), ours);
    }

    #[test]
    fn a_part_ends_before_it_has_too_many_pictures() {
        let scanned = Look {
            pages: 20,
            pictures: (1..=20).collect(),
        };
        assert_eq!(last_page(&scanned, 1), 8);
        assert_eq!(last_page(&scanned, 17), 20);
        let manual = Look {
            pages: 210,
            pictures: vec![1, 210],
        };
        assert_eq!(last_page(&manual, 1), 100);
        assert_eq!(last_page(&manual, 201), 210);
    }
}
