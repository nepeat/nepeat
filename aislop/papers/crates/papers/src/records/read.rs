//! Has a paper read and tagged. What is done already is not done again, so this can start again at any point.

use super::{LONG, PAPER, PICTURES_AT_ONCE, Records, TAGGED_PAGES, Trouble, store::Reading};
use crate::{
    files::sha256,
    wire::{Read, Tagged, ToTag, VISION_PAGES},
};
use axum::{body::Bytes, http::StatusCode};
use job_queue::{Outcome, Queue};
use page_reader::Look;
use reqwest::Response;
use serde::de::DeserializeOwned;
use std::time::Duration;

/// The most text pages in one call to the reader.
const PAGES_AT_ONCE: u32 = 100;

const MINUTE: Duration = Duration::from_secs(60);

impl Records {
    async fn hand_off(&self, paper: i64, kind: &str) -> sqlx::Result<()> {
        let key = paper.to_string();
        if kind == LONG {
            self.queue.ensure(LONG, &key).await?;
        } else {
            self.queue.add(PAPER, &key).await?;
        }
        let mut db = self.store.pool().acquire().await?;
        let screen: bool =
            sqlx::query_scalar("SELECT EXISTS (SELECT FROM home_papers WHERE paper_id=$1 AND origin='Screen')")
                .bind(paper)
                .fetch_one(&mut *db)
                .await?;
        if screen {
            Queue::prioritize_in(&mut db, kind, &key).await?;
        }
        Ok(())
    }

    pub(super) async fn understand(&self, paper: i64) -> Result<Outcome, Trouble> {
        let mut reading = self.store.reading(paper, false).await?;
        if reading.is_none() {
            let file = self.fetch(paper).await?;
            let _turn = self.turn.lock().await;
            let look = self.look(paper, &file).await?;
            if last_page(&look, 1) == look.pages {
                reading = Some(self.read(paper, &file, &look).await?);
            }
        }
        if !reading.as_ref().is_some_and(|r| r.finished) {
            self.hand_off(paper, LONG).await?;
        }
        // A long file gets its name as soon as its first pages are read. That job asks for this one again.
        let Some(reading) = reading.filter(|r| r.finished || r.ready >= TAGGED_PAGES) else {
            return Ok(Outcome::Done);
        };
        if !reading.finished
            && sqlx::query_scalar::<_, bool>(
                "SELECT EXISTS(SELECT FROM source_readings s JOIN readings r ON r.paper_id=s.paper_id
             WHERE r.id=$1 AND r.id<>s.id AND r.reader='pp-ocrv6-small' AND EXISTS (
              SELECT FROM pages p WHERE p.reading_id IN (s.id,r.id) AND p.layout ? 'scan'))",
            )
            .bind(reading.id)
            .fetch_one(&self.store.pool())
            .await?
        {
            return Ok(Outcome::Done);
        }
        let previous = self.store.tagging_needs_retry(reading.id).await?;
        if !matches!(previous, Some((false, _))) {
            let begun = self.store.now().await?;
            let mut first = ToTag {
                known: self.store.known_for(paper).await?,
                pages: self.store.pages(reading.id, TAGGED_PAGES).await?,
                total: reading.total,
                arrived: self.store.arrived(paper).await?,
                home_currency: self.home_currency.clone(),
                again: previous.is_some(),
                images: vec![],
            };
            if first.is_wordless() {
                let name = self.store.sha256_of(paper).await?;
                let name = name.ok_or_else(|| Trouble::Failed("there is no such paper".into()))?;
                let pages: Vec<_> = first
                    .pages
                    .iter()
                    .map(|page| {
                        (
                            name.clone(),
                            page.number,
                            page.scan.as_ref().unwrap_or(&reading.version).clone(),
                        )
                    })
                    .collect();
                first.images = self.pictures(&pages).await?;
            }
            let mut moved = self.moved(paper, reading.id).await?;
            if !reading.finished && !moved.is_empty() {
                return Ok(Outcome::Done);
            }
            let tagged = self.tag(&first, None).await?;
            if !tagged.retry || previous.is_none() {
                let mut retries = 3;
                while !self
                    .store
                    .add_guesses_and_move(reading.id, &tagged, begun, &moved)
                    .await?
                {
                    if retries == 0 {
                        return Err(Trouble::Failed("Saved places kept changing during the reading".into()));
                    }
                    retries -= 1;
                    moved = self.moved(paper, reading.id).await?;
                }
            }
            if tagged.retry {
                // After a minute, then after an hour, and then ever more seldom: what goes wrong each time may cost each time.
                let delay = previous.map_or(MINUTE, |(_, waited)| waited.clamp(60 * MINUTE, 24 * 60 * MINUTE));
                return Ok(Outcome::Later(delay));
            }
        }
        Ok(Outcome::Done)
    }

    /// The first pages as the screens show them, small enough for Claude. None when the reader cannot draw one of them.
    pub(super) async fn pictures(&self, pages: &[(String, u32, String)]) -> Result<Vec<String>, Trouble> {
        let mut pictures = vec![];
        for (name, number, version) in pages.iter().take(VISION_PAGES as usize) {
            let drawing = self.files.picture(name, *number, false, version);
            let drawn = match crate::files::BACKGROUND.scope((), drawing).await {
                Ok(drawn) => drawn,
                Err(error) => {
                    let status = error.downcast_ref::<reqwest::Error>().and_then(reqwest::Error::status);
                    if status == Some(StatusCode::UNPROCESSABLE_ENTITY) {
                        return Ok(vec![]);
                    }
                    return Err(Trouble::Outage(format!("the picture of page {number}: {error:#}")));
                }
            };
            let small = tokio::task::spawn_blocking(move || crate::api::reread::pictures(drawn, false)).await;
            let Some(small) = small.ok().flatten() else {
                return Ok(vec![]);
            };
            pictures.extend(small);
        }
        Ok(pictures)
    }

    pub(super) async fn tag(&self, paper: &ToTag, request: Option<&str>) -> Result<Tagged, Trouble> {
        let mut send = self.http.post(format!("{}/tag", self.tagger)).json(paper);
        if let Some(id) = request {
            send = send.header("X-Papers-Tag-Request", id);
        }
        understood("the tagger", send.send().await).await
    }

    /// Reads the next pages of a long file and then lets others go first.
    pub(super) async fn read_a_part(&self, paper: i64) -> Result<Outcome, Trouble> {
        let reading = self.store.reading(paper, false).await?;
        if reading.as_ref().is_some_and(|r| r.finished) {
            self.file.lock().await.take();
            self.hand_off(paper, PAPER).await?;
            return Ok(Outcome::Done);
        }
        let kept = self.file.lock().await.clone().filter(|(of, _)| *of == paper);
        let file = match kept {
            Some((_, file)) => file,
            None => {
                let file = self.fetch(paper).await?;
                *self.file.lock().await = Some((paper, file.clone()));
                file
            }
        };
        let _turn = self.turn.lock().await;
        let look = self.look(paper, &file).await?;
        let ready = reading.as_ref().map_or(0, |r| r.ready);
        let begun = self.store.now().await?;
        let read = self.read_pages(paper, &file, ready + 1, &look).await?;
        let added = self.store.add_pages(paper, reading.map(|r| r.id), &read, begun).await?;
        if added.is_none() {
            self.store.forget(paper).await?;
        } else if ready < TAGGED_PAGES {
            self.hand_off(paper, PAPER).await?;
        }
        Ok(Outcome::More)
    }

    pub(super) async fn fetch(&self, paper: i64) -> Result<Bytes, Trouble> {
        let name = self.store.sha256_of(paper).await?;
        let name = name.ok_or_else(|| Trouble::Failed("there is no such paper".into()))?;
        let file = self.files.original(&name).await;
        let file = file.map_err(|error| Trouble::Outage(format!("the file store: {error:#}")))?;
        let file = file.ok_or_else(|| Trouble::Failed("its file is not in the file store".into()))?;
        if sha256(&file) != name {
            return Err(Trouble::Failed("its file is damaged in the file store".into()));
        }
        Ok(file)
    }

    /// Which pages are pictures. A file is looked through once.
    async fn look(&self, paper: i64, file: &Bytes) -> Result<Look, Trouble> {
        if let Some(look) = self.store.look(paper).await? {
            return Ok(look);
        }
        let begun = self.store.now().await?;
        let url = format!("{}/look", self.reader);
        let look = understood("the reader", self.http.post(url).body(file.clone()).send().await).await?;
        self.store.looked(paper, &look, begun).await?;
        Ok(look)
    }

    /// A short file gets one call. If the reader stopped early the long worker continues.
    async fn read(&self, paper: i64, file: &Bytes, look: &Look) -> Result<Reading, Trouble> {
        let begun = self.store.now().await?;
        let read = self.read_pages(paper, file, 1, look).await?;
        if self.store.add_pages(paper, None, &read, begun).await?.is_none() {
            self.store.forget(paper).await?;
            return Err(other_pages());
        }
        let reading = self.store.reading(paper, false).await?;
        reading.ok_or_else(|| Trouble::Failed("it is to be read again already".into()))
    }

    /// The reader may give fewer pages than it is asked for, when they are very full. None at all is a failure, because
    /// asking for the same ones again would never end.
    async fn read_pages(&self, paper: i64, file: &Bytes, from: u32, look: &Look) -> Result<Read, Trouble> {
        let url = format!("{}/read?from={from}&to={}", self.reader, last_page(look, from));
        let read: Read = understood("the reader", self.http.post(url).body(file.clone()).send().await).await?;
        if read.total != look.pages {
            self.store.forget(paper).await?;
            return Err(other_pages());
        }
        if read.pages.is_empty() || !(from..).zip(&read.pages).all(|(number, page)| page.number == number) {
            return Err(other_pages());
        }
        Ok(read)
    }
}

fn other_pages() -> Trouble {
    Trouble::Failed("the reader gave other pages than it was asked for".into())
}

impl std::error::Error for Trouble {}

/// The answer of a service of ours.
pub(super) async fn understood<T: DeserializeOwned>(who: &str, sent: reqwest::Result<Response>) -> Result<T, Trouble> {
    let told = |error: reqwest::Error| format!("{who}: {:#}", anyhow::Error::from(error.without_url()));
    let answer = sent.map_err(|error| {
        // One that was reached and then fell silent may have stumbled over this very paper.
        if error.is_connect() {
            Trouble::Outage(told(error))
        } else {
            Trouble::Failed(told(error))
        }
    })?;
    let status = answer.status();
    if status.is_success() {
        return answer.json().await.map_err(|error| Trouble::Failed(told(error)));
    }
    let text = answer.text().await.unwrap_or_default();
    let text = format!("{who} said {status}: {}", text.chars().take(300).collect::<String>());
    Err(if status == StatusCode::SERVICE_UNAVAILABLE {
        Trouble::Outage(text)
    } else {
        Trouble::Failed(text)
    })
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
    fn a_part_ends_before_it_has_too_many_pictures() {
        let scanned = Look {
            pdf_version: page_reader::PDF_VERSION.into(),
            pages: 20,
            pictures: (1..=20).collect(),
        };
        assert_eq!(last_page(&scanned, 1), 8);
        assert_eq!(last_page(&scanned, 17), 20);
        let manual = Look {
            pdf_version: page_reader::PDF_VERSION.into(),
            pages: 210,
            pictures: vec![1, 210],
        };
        assert_eq!(last_page(&manual, 1), 100);
        assert_eq!(last_page(&manual, 201), 210);
    }
}
