//! The records with a real PostgreSQL in TEST_DATABASE_URL, and with a reader, a tagger and files that are made up here.

use super::*;
mod arrangements;
mod names;
mod scans;
mod second;
use crate::wire::{About, BillLine, LineKind, Printed, Read, Tagged, ToTag};
use axum::extract::Query;
use page_reader::{Line, Look, Quad, Source};
use sqlx::PgPool;
use std::sync::{
    Mutex,
    atomic::{AtomicU32, Ordering},
};

const HOME: &str = "home";

/// A file is written as "name:pages", and each of its pages says the name and the version of the reader.
#[derive(Default)]
struct World {
    files: BTreeMap<String, Bytes>,
    off: bool,
    version: u32,
    looks: usize,
    /// What the reader was asked, in order.
    asked: Vec<String>,
    /// How long it takes for an answer.
    slow: Duration,
    /// The reader answers without any page.
    empty: bool,
    fallback: bool,
    /// Whether the tagger was told that it is not the first time, in order.
    again: Vec<bool>,
}

type Made = Arc<Mutex<World>>;

#[async_trait::async_trait]
impl Files for Mutex<World> {
    async fn original(&self, sha256: &str) -> Result<Option<Bytes>> {
        let world = self.lock().unwrap();
        anyhow::ensure!(!world.off, "it is off");
        Ok(world.files.get(sha256).cloned())
    }

    async fn put(&self, file: Bytes) -> Result<String> {
        let mut world = self.lock().unwrap();
        anyhow::ensure!(!world.off, "it is off");
        let name = files::sha256(&file);
        world.files.insert(name.clone(), file);
        Ok(name)
    }

    /// A paper with a few words only is shown to the tagger.
    async fn picture(&self, _: &str, _: u32, _: bool, _: &str) -> Result<Bytes> {
        let mut jpeg = std::io::Cursor::new(vec![]);
        image::RgbImage::new(8, 8).write_to(&mut jpeg, image::ImageFormat::Jpeg)?;
        Ok(jpeg.into_inner().into())
    }
}

fn pages(file: &str) -> u32 {
    file.split(':').nth(1).unwrap().parse().unwrap()
}

fn made_up(world: &World, file: &str, numbers: std::ops::RangeInclusive<u32>) -> Read {
    let page = |number| Page {
        scan: None,
        number,
        width: 600.0,
        height: 800.0,
        source: Source::Text,
        lines: vec![Line {
            text: format!("{} by {}", file.split(':').next().unwrap(), world.version),
            sure: 1.0,
            quad: [[0.1, 0.1], [0.9, 0.1], [0.9, 0.13], [0.1, 0.13]],
            row: 1,
            edges: vec![],
        }],
    };
    Read {
        plain: false,
        by: about("reader", world.version),
        total: pages(file),
        pages: numbers.map(page).collect(),
    }
}

fn about(name: &str, version: u32) -> About {
    About {
        name: name.into(),
        version: version.to_string(),
    }
}

fn title(value: &str) -> Guess {
    Guess {
        field: Field::Title,
        state: Found::Found,
        value: Some(value.into()),
        sure: 0.9,
        place: None,
    }
}

async fn database() -> String {
    static NEXT: AtomicU32 = AtomicU32::new(0);
    let url = std::env::var("TEST_DATABASE_URL").expect("TEST_DATABASE_URL names a PostgreSQL for tests");
    let name = format!(
        "records_{}_{}",
        std::process::id(),
        NEXT.fetch_add(1, Ordering::Relaxed)
    );
    let pool = PgPool::connect(&url).await.unwrap();
    sqlx::raw_sql(sqlx::AssertSqlSafe(format!("CREATE SCHEMA {name}")))
        .execute(&pool)
        .await
        .unwrap();
    let mark = if url.contains('?') { '&' } else { '?' };
    format!("{url}{mark}options=-csearch_path%3D{name}")
}

async fn start() -> (Shared, Made) {
    let world: Made = Arc::new(Mutex::new(World {
        version: 1,
        ..World::default()
    }));
    let app = Router::new()
        .route(
            "/look",
            post(|State(world): State<Made>, file: String| async move {
                let slow = {
                    let mut world = world.lock().unwrap();
                    world.looks += 1;
                    world.asked.push(format!("look {file}"));
                    world.slow
                };
                tokio::time::sleep(slow).await;
                let pages = pages(&file);
                Json(Look {
                    pdf_version: page_reader::PDF_VERSION.into(),
                    pages,
                    pictures: (1..=pages).collect(),
                })
            }),
        )
        .route(
            "/read",
            post(
                |State(world): State<Made>, Query(asked): Query<BTreeMap<String, u32>>, file: String| async move {
                    let slow = {
                        let mut world = world.lock().unwrap();
                        world.asked.push(format!("read {file} from {}", asked["from"]));
                        world.slow
                    };
                    tokio::time::sleep(slow).await;
                    let world = world.lock().unwrap();
                    let mut read = made_up(&world, &file, asked["from"]..=asked["to"]);
                    if world.empty {
                        read.pages.clear();
                    }
                    Json(read)
                },
            ),
        )
        .route(
            "/tag",
            post(|State(world): State<Made>, Json(paper): Json<ToTag>| async move {
                world.lock().unwrap().again.push(paper.again);
                if world.lock().unwrap().fallback {
                    let mut tagged = crate::tagger::answer(&paper);
                    tagged.retry = true;
                    return Json(tagged);
                }
                let guesses = vec![title(&format!("Title of {}", paper.pages[0].lines[0].text))];
                Json(Tagged {
                    choices: vec![],
                    paystub: None,
                    by: about("tagger", 1),
                    guesses,
                    retry: false,
                    bill: None,
                })
            }),
        )
        .with_state(world.clone());
    let socket = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}", socket.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(socket, app).await.unwrap() });
    let store = Store::open(&database().await).await.unwrap();
    let records = Records {
        queue: Queue::open(store.pool()).await.unwrap(),
        store,
        files: world.clone(),
        http: reqwest::Client::new(),
        reader: url.clone(),
        tagger: url,
        key: String::new(),
        home: HOME.into(),
        home_currency: "USD".into(),
        file: tokio::sync::Mutex::default(),
        turn: tokio::sync::Mutex::default(),
    };
    (Arc::new(records), world)
}

#[tokio::test]
async fn records_reads_and_writes_corrections_in_the_configured_home() {
    let (mut records, _) = start().await;
    Arc::get_mut(&mut records).unwrap().home = "second".into();
    let id = put_in(&records, "letter:1").await;
    let change = Correction {
        value: Some("My letter".into()),
        place: None,
    };
    let status = correct(State(records.clone()), Path((id, Field::Title)), Json(change))
        .await
        .ok()
        .unwrap();
    assert_eq!(status, StatusCode::NO_CONTENT);
    assert!(records.store.corrections(id, HOME).await.unwrap().is_empty());
    assert_eq!(
        records.store.corrections(id, "second").await.unwrap()[&Field::Title]
            .value
            .as_deref(),
        Some("My letter")
    );

    let response = paper(State(records), Path(id)).await.ok().unwrap();
    let body = axum::body::to_bytes(response.into_body(), 65536).await.unwrap();
    let shown: Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(shown["values"][0]["value"], "My letter");
}

/// Puts a file in the way a request does.
async fn put_in(records: &Shared, file: &str) -> i64 {
    let name = records.files.put(Bytes::from(file.to_owned())).await.unwrap();
    records.store.take_in(&name).await.unwrap()
}

/// Works on everything that is waiting, and returns how many jobs that were.
async fn work(records: &Records) -> usize {
    let mut done = 0;
    while let Some(job) = records
        .queue
        .take(&[PAPER, LONG], Duration::from_secs(60))
        .await
        .unwrap()
    {
        let paper = job.key.parse().unwrap();
        let outcome = match job.kind.as_str() {
            LONG => records.read_a_part(paper).await,
            _ => records.understand(paper).await,
        };
        let outcome = outcome.unwrap_or_else(Outcome::from);
        records.queue.finish(&job, outcome).await.unwrap();
        done += 1;
        assert!(done < 60, "the work never ends");
    }
    done
}

async fn texts(records: &Records, paper: i64) -> Vec<String> {
    let reading = records.store.reading(paper, true).await.unwrap();
    let reading = reading.expect("a finished reading");
    let pages = records.store.pages(reading.id, u32::MAX).await.unwrap();
    pages.iter().map(text).collect()
}

/// How many papers are unread, and how many are untagged.
async fn unfinished(records: &Records) -> (usize, usize) {
    let (unread, untagged) = records.store.unfinished().await.unwrap();
    (unread.len(), untagged.len())
}

async fn told(records: &Records, paper: i64) -> Option<String> {
    let (_, mut guesses, _) = records.store.guesses(paper).await.unwrap()?;
    guesses.remove(0).value
}

#[tokio::test]
async fn a_screen_scan_goes_first_on_both_sides_of_the_long_worker() {
    let (records, _) = start().await;
    let scan = put_in(&records, "scan:9").await;
    sqlx::query("INSERT INTO home_papers(home,paper_id,name,media_type,origin) VALUES('test',$1,'desk.pdf','application/pdf','Screen')")
        .bind(scan)
        .execute(&records.store.pool())
        .await
        .unwrap();
    let take = async |kind| records.queue.take(&[kind], LEASE).await.unwrap().unwrap();
    let first = take(PAPER).await;
    let batch = put_in(&records, "batch:9").await;
    records.queue.add(LONG, &batch.to_string()).await.unwrap();
    let outcome = records.understand(scan).await.unwrap();
    records.queue.finish(&first, outcome).await.unwrap();
    let chunk = take(LONG).await;
    assert_eq!(chunk.key, scan.to_string());
    records.read_a_part(scan).await.unwrap();
    assert_eq!(take(PAPER).await.key, scan.to_string());
}

#[tokio::test]
async fn a_long_file_is_looked_through_once_and_read_to_its_end() {
    let (records, world) = start().await;
    let paper = put_in(&records, "minutes:30").await;
    work(&records).await;
    assert_eq!(texts(&records, paper).await, vec!["minutes by 1"; 30]);
    assert_eq!(told(&records, paper).await.as_deref(), Some("Title of minutes by 1"));
    assert_eq!(world.lock().unwrap().looks, 1);
    assert_eq!(unfinished(&records).await, (0, 0));
}

#[tokio::test]
async fn an_old_page_count_does_not_select_a_hundred_scans_at_once() -> Result<()> {
    let (records, world) = start().await;
    let id = put_in(&records, "manual:150").await;
    sqlx::query("UPDATE papers SET look='{\"pages\":150,\"pictures\":[]}',looked_at=clock_timestamp() WHERE id=$1")
        .bind(id)
        .execute(&records.store.pool())
        .await?;
    records.read_a_part(id).await?;
    assert_eq!(records.store.reading(id, false).await?.unwrap().ready, 8);
    world.lock().unwrap().version = 2;
    records.read_a_part(id).await?;
    assert!(records.store.look(id).await?.is_none());
    records.read_a_part(id).await?;
    assert_eq!(world.lock().unwrap().looks, 2);
    Ok(())
}

#[tokio::test]
async fn a_text_manual_yields_to_a_letter_and_resumes_at_the_next_page() {
    let (records, world) = start().await;
    let manual = put_in(&records, "manual:201").await;
    let letter = put_in(&records, "letter:1").await;
    records
        .store
        .looked(
            manual,
            &Look {
                pdf_version: page_reader::PDF_VERSION.into(),
                pages: 201,
                pictures: vec![],
            },
            records.store.now().await.unwrap(),
        )
        .await
        .unwrap();
    records.understand(manual).await.unwrap();
    assert!(world.lock().unwrap().asked.is_empty());
    records.read_a_part(manual).await.unwrap();
    records.understand(letter).await.unwrap();
    work(&records).await;
    assert_eq!(texts(&records, manual).await, vec!["manual by 1"; 201]);
    assert_eq!(
        world.lock().unwrap().asked,
        [
            "read manual:201 from 1",
            "look letter:1",
            "read letter:1 from 1",
            "read manual:201 from 101",
            "read manual:201 from 201",
        ]
    );
}

#[tokio::test]
async fn two_long_files_keep_their_own_pages() {
    let (records, _) = start().await;
    let (first, second) = (put_in(&records, "first:20").await, put_in(&records, "second:11").await);
    // The parts of both take turns.
    work(&records).await;
    assert_eq!(texts(&records, first).await, vec!["first by 1"; 20]);
    assert_eq!(texts(&records, second).await, vec!["second by 1"; 11]);
}

#[tokio::test]
async fn a_letter_waits_for_one_part_of_a_long_file() {
    let (records, world) = start().await;
    let (long, letter) = (put_in(&records, "minutes:24").await, put_in(&records, "letter:1").await);
    world.lock().unwrap().slow = Duration::from_millis(100);
    let reading = tokio::spawn({
        let records = records.clone();
        async move { while !matches!(records.read_a_part(long).await.unwrap(), Outcome::Done) {} }
    });
    // It comes while the first part is read.
    tokio::time::sleep(Duration::from_millis(150)).await;
    records.understand(letter).await.unwrap();
    reading.await.unwrap();
    let asked = &world.lock().unwrap().asked;
    assert_eq!(
        asked.as_slice(),
        [
            "look minutes:24",
            "read minutes:24 from 1",
            "look letter:1",
            "read letter:1 from 1",
            "read minutes:24 from 9",
            "read minutes:24 from 17",
        ]
    );
}

#[tokio::test]
async fn a_new_version_of_the_reader_starts_from_the_first_page() {
    let (records, world) = start().await;
    let paper = put_in(&records, "minutes:20").await;
    records.read_a_part(paper).await.unwrap();
    world.lock().unwrap().version = 2;
    work(&records).await;
    assert_eq!(texts(&records, paper).await, vec!["minutes by 2"; 20]);
    let reading = records.store.reading(paper, true).await.unwrap().unwrap();
    assert_eq!(reading.version, "2");
}

#[tokio::test]
async fn an_unreadable_file_stops_alerting_only_when_every_home_deleted_it() {
    let (records, _) = start().await;
    let pool = records.store.pool();
    put_in(&records, "broken:1").await;
    sqlx::query("UPDATE jobs SET tries=5,given_up=true,error='cannot read'")
        .execute(&pool)
        .await
        .unwrap();
    let gauge = || async {
        let response = metrics(State(records.clone())).await.unwrap().into_response();
        let body = axum::body::to_bytes(response.into_body(), 1024).await.unwrap();
        String::from_utf8(body.to_vec()).unwrap()
    };
    assert!(gauge().await.ends_with("papers_jobs_given_up 1\n"));
    sqlx::query(
        "INSERT INTO home_papers(home,paper_id,name,media_type,state) VALUES
        ('a',1,'broken.pdf','application/pdf','deleted'), ('b',1,'other.pdf','application/pdf','active')",
    )
    .execute(&pool)
    .await
    .unwrap();
    assert!(gauge().await.ends_with("papers_jobs_given_up 1\n"));
    sqlx::query("UPDATE home_papers SET state='deleted' WHERE home='b'")
        .execute(&pool)
        .await
        .unwrap();
    assert!(gauge().await.ends_with("papers_jobs_given_up 0\n"));
    sqlx::query("UPDATE home_papers SET state='active' WHERE home='a'")
        .execute(&pool)
        .await
        .unwrap();
    assert!(gauge().await.ends_with("papers_jobs_given_up 1\n"));
}

#[tokio::test]
async fn a_long_file_that_was_given_up_is_read_when_somebody_asks_again() {
    let (records, world) = start().await;
    let paper = put_in(&records, "minutes:20").await;
    for way in ["upload", "again"] {
        world.lock().unwrap().empty = true;
        records.store.outdate(true).await.unwrap();
        for _ in 0..8 {
            work(&records).await;
            sqlx::query("UPDATE jobs SET due_at = now()")
                .execute(&records.store.pool())
                .await
                .unwrap();
        }
        let troubles = records.queue.troubles().await.unwrap();
        assert!(troubles[0].given_up && troubles[0].kind == LONG, "{troubles:?}");
        world.lock().unwrap().empty = false;
        assert_eq!(work(&records).await, 0);
        match way {
            "upload" => assert_eq!(put_in(&records, "minutes:20").await, paper),
            _ => assert_eq!(records.store.outdate(true).await.unwrap(), 1),
        }
        work(&records).await;
        assert_eq!(texts(&records, paper).await.len(), 20);
        assert_eq!(unfinished(&records).await, (0, 0));
    }
}

#[tokio::test]
async fn pages_that_do_not_go_on_end_the_reading() {
    let (records, world) = start().await;
    let paper = put_in(&records, "a:9").await;
    let store = &records.store;
    let now = store.now().await.unwrap();
    let add = async |reading, file: &str, numbers| {
        let read = made_up(&world.lock().unwrap(), file, numbers);
        store.add_pages(paper, reading, &read, now).await.unwrap()
    };
    let reading = add(None, "a:9", 1..=4).await;
    assert_eq!(add(reading, "a:9", 6..=9).await, None, "page 5 is missing");
    let reading = add(None, "a:9", 1..=4).await;
    assert_eq!(add(reading, "a:7", 5..=7).await, None, "a file of another length");
    assert!(store.reading(paper, false).await.unwrap().is_none());
    let reading = add(None, "a:9", 1..=4).await;
    // A worker that was slow brings the same pages once more.
    assert_eq!(add(reading, "a:9", 1..=4).await, reading);
    assert_eq!(add(reading, "a:9", 5..=9).await, reading);
    assert_eq!(store.reading(paper, true).await.unwrap().map(|r| r.id), reading);
}

#[tokio::test]
async fn guesses_for_an_older_reading_do_not_hide_newer_ones() {
    let (records, world) = start().await;
    let paper = put_in(&records, "a:1").await;
    let store = &records.store;
    let now = store.now().await.unwrap();
    let read = made_up(&world.lock().unwrap(), "a:1", 1..=1);
    let old = store.add_pages(paper, None, &read, now).await.unwrap().unwrap();
    let new = store.add_pages(paper, None, &read, now).await.unwrap().unwrap();
    for (reading, name) in [(new, "new"), (old, "old")] {
        let tagged = Tagged {
            choices: vec![],
            paystub: None,
            by: about("tagger", 1),
            guesses: vec![title(name)],
            retry: false,
            bill: None,
        };
        store.add_guesses(reading, &tagged, now).await.unwrap();
    }
    assert_eq!(told(&records, paper).await.as_deref(), Some("new"));
}

#[tokio::test]
async fn an_answer_that_was_asked_for_earlier_does_not_hide_a_later_one() {
    let (records, _) = start().await;
    let paper = put_in(&records, "a:1").await;
    work(&records).await;
    let store = &records.store;
    let reading = store.reading(paper, true).await.unwrap().unwrap().id;
    let before = store.now().await.unwrap();
    store.outdate(false).await.unwrap();
    let after = store.now().await.unwrap();
    for (begun, name) in [(after, "later"), (before, "earlier")] {
        let tagged = Tagged {
            choices: vec![],
            paystub: None,
            by: about("tagger", 1),
            guesses: vec![title(name)],
            retry: false,
            bill: None,
        };
        store.add_guesses(reading, &tagged, begun).await.unwrap();
    }
    assert_eq!(told(&records, paper).await.as_deref(), Some("later"));
    assert_eq!(unfinished(&records).await, (0, 0));
}

#[tokio::test]
async fn what_is_to_be_done_again_has_its_job_and_is_a_problem_until_it_is_done() {
    let (records, world) = start().await;
    let paper = put_in(&records, "bill:1").await;
    assert_eq!(unfinished(&records).await, (1, 1));
    work(&records).await;
    assert_eq!((unfinished(&records).await, work(&records).await), ((0, 0), 0));
    let before = records.store.now().await.unwrap();
    records.store.outdate(false).await.unwrap();
    assert_eq!(unfinished(&records).await, (0, 1));
    records.store.outdate(true).await.unwrap();
    assert_eq!(unfinished(&records).await, (1, 1));
    // A reading that began before is late and does not count.
    let late = made_up(&world.lock().unwrap(), "bill:1", 1..=1);
    records.store.add_pages(paper, None, &late, before).await.unwrap();
    assert_eq!(unfinished(&records).await, (1, 1));
    assert!(work(&records).await > 0);
    assert_eq!(unfinished(&records).await, (0, 0));
}

#[tokio::test]
async fn reference_preview_is_repeatable_and_skips_corrections() {
    let store = Store::open(&database().await).await.unwrap();
    Queue::open(store.pool()).await.unwrap();
    for name in ["rates", "corrected", "line", "bill", "reread", "kind", "due"] {
        let id = store.take_in(name).await.unwrap();
        let filing: i64 = sqlx::query_scalar(
            "INSERT INTO home_papers(home,paper_id,name,media_type) VALUES('test',$1,'example.pdf','application/pdf') RETURNING id",
        )
        .bind(id)
        .fetch_one(&store.pool())
        .await
        .unwrap();
        let mut read = made_up(&World::default(), "example:2", 1..=2);
        let invoice = crate::api::tests::page(
            1,
            "INVOICE\nBill to: Ari Moss\nEnergy $8.00\nMeter $2.00\nAmount due $10.00",
        );
        let mut tagged = crate::tagger::answer(&ToTag {
            known: vec![],
            pages: vec![invoice.clone()],
            total: 1,
            arrived: "2026-12-29".parse().unwrap(),
            home_currency: "USD".into(),
            again: false,
            images: vec![],
        });
        assert!(tagged.bill.is_some());
        tagged.guesses.push(Guess {
            field: Field::Due,
            ..title("2026-12-30")
        });
        read.pages[0] = if name == "bill" {
            invoice
        } else {
            crate::api::tests::page(1, "Tariff No. 9\nRates effective 2026-04-10")
        };
        read.pages[1] = crate::api::tests::page(2, "How a bill is calculated\nTotal bill $10.00");
        let now = store.now().await.unwrap();
        let reading = store.add_pages(id, None, &read, now).await.unwrap().unwrap();
        store.add_guesses(reading, &tagged, now).await.unwrap();
        if matches!(name, "rates" | "reread") {
            for (field, value) in [("date", "2026-04-12"), ("sender", "Birchbank Electric")] {
                store.correct(id, "test", field, Some(value), None).await.unwrap();
            }
        }
        if name == "reread" {
            sqlx::query(
                "INSERT INTO arranged_tagging(filing_id,tagger,version,finished_at,line_tagging,line_pages)
                 SELECT $1,$2,'1',now(),tagging,total FROM visible_papers WHERE id=$1",
            )
            .bind(filing)
            .bind(crate::wire::SONNET)
            .execute(&store.pool())
            .await
            .unwrap();
            arranged::save_fields(&mut store.pool().acquire().await.unwrap(), filing, tagged)
                .await
                .unwrap();
        } else if name == "corrected" {
            store.correct(id, "test", "amount", None, None).await.unwrap();
        } else if matches!(name, "kind" | "due") {
            let value = if name == "kind" { "Bill" } else { "2027-01-02" };
            store.correct(id, "test", name, Some(value), None).await.unwrap();
        } else if name == "line" {
            sqlx::query(
                "WITH d AS (INSERT INTO decisions(filing_id,previous,skipped_before) VALUES($1,'before',false) RETURNING token)
                 INSERT INTO line_corrections(home,line_id,decision,value)
                 SELECT 'test',l.id,d.token,'USD1.00' FROM lines l,d WHERE l.paper_id=$2 LIMIT 1",
            ).bind(filing).bind(id).execute(&store.pool()).await.unwrap();
        }
    }
    assert_eq!(store.check_references("USD", false).await.unwrap(), [1, 5]);
    assert!(store.guesses(1).await.unwrap().unwrap().2.is_some());
    assert_eq!(store.check_references("USD", true).await.unwrap(), [1, 5]);
    assert!(store.check_references("USD", false).await.unwrap().is_empty());
    let left: i64 = sqlx::query_scalar("SELECT count(*) FROM visible_bill_lines WHERE filing_id IN (1,5)")
        .fetch_one(&store.pool())
        .await
        .unwrap();
    assert_eq!(left, 0);
    for filing in [1_i64, 5] {
        let visible: Vec<(String, String, bool)> = sqlx::query_as(
            "SELECT field,value,corrected FROM effective_fields
             WHERE filing_id=$1 AND field IN ('date','sender','kind','amount','due') ORDER BY field",
        )
        .bind(filing)
        .fetch_all(&store.pool())
        .await
        .unwrap();
        assert_eq!(
            visible,
            [
                ("date".into(), "2026-04-12".into(), true),
                ("kind".into(), "Reference".into(), false),
                ("sender".into(), "Birchbank Electric".into(), true),
            ]
        );
    }
    let (_, guesses, bill) = store.guesses(1).await.unwrap().unwrap();
    assert!(bill.is_none());
    assert!(!guesses.iter().any(|g| matches!(g.field, Field::Due | Field::Amount)));
    for (field, value) in [(Field::Kind, "Reference"), (Field::Date, "2026-04-10")] {
        assert!(
            guesses
                .iter()
                .any(|g| g.field == field && g.value.as_deref() == Some(value))
        );
    }
    for id in [2, 3, 4, 6, 7] {
        assert!(store.guesses(id).await.unwrap().unwrap().2.is_some());
    }
}

#[tokio::test]
async fn discount_preview_only_repairs_unedited_bills_that_now_add_up() {
    let store = Store::open(&database().await).await.unwrap();
    Queue::open(store.pool()).await.unwrap();
    for name in ["receipt", "reread", "amount", "line", "already", "still wrong"] {
        let id = store.take_in(name).await.unwrap();
        sqlx::query(
            "INSERT INTO home_papers(home,paper_id,name,media_type) VALUES('test',$1,'sale.pdf','application/pdf')",
        )
        .bind(id)
        .execute(&store.pool())
        .await
        .unwrap();
        let mut read = made_up(&World::default(), "sale:1", 1..=1);
        read.pages[0] = crate::api::tests::page(
            1,
            "RECEIPT\nMug $4.00\nOriginal price $6.00\nDiscount -$2.00\nSubtotal $4.00\nTotal $4.00",
        );
        let now = store.now().await.unwrap();
        let reading = store.add_pages(id, None, &read, now).await.unwrap().unwrap();
        let mut tx = store.pool().begin().await.unwrap();
        let paper = arranged::input(&mut tx, id, "USD".into()).await.unwrap();
        let mut tagged = crate::tagger::answer(&paper);
        let bill = tagged.bill.as_mut().unwrap();
        assert!(bill.adds_up());
        if name != "already" {
            let mut coupon = bill.lines[0].clone();
            coupon.kind = LineKind::Discount;
            coupon.name = "Discount".into();
            coupon.place.quad = read.pages[0].lines[3].quad;
            coupon.amount_place = coupon.place.clone();
            coupon.amount = -200;
            bill.lines.push(coupon);
            if name == "still wrong" {
                bill.lines[0].amount -= 1;
            }
            bill.difference = Some(bill.lines[0].amount - 600);
        }
        store.add_guesses(reading, &tagged, now).await.unwrap();
        match name {
            "amount" => store
                .correct(id, "test", "amount", Some("USD4.00"), None)
                .await
                .unwrap(),
            "line" => {
                sqlx::query("WITH d AS (INSERT INTO decisions(filing_id,previous,skipped_before) VALUES($1,'before',false) RETURNING token)
                    INSERT INTO line_corrections(home,line_id,decision,value)
                    SELECT 'test',l.id,d.token,'USD4.00' FROM lines l,d WHERE l.paper_id=$1 LIMIT 1")
                    .bind(id).execute(&mut *tx).await.unwrap();
            }
            "reread" => {
                sqlx::query("INSERT INTO arranged_tagging(filing_id,finished_at) VALUES($1,now())")
                    .bind(id)
                    .execute(&mut *tx)
                    .await
                    .unwrap();
                arranged::save(&mut tx, id, &paper, tagged).await.unwrap();
            }
            _ => {}
        }
        tx.commit().await.unwrap();
    }
    assert_eq!(store.check_discounts("USD", false).await.unwrap(), [1, 2]);
    assert_eq!(store.check_discounts("USD", true).await.unwrap(), [1, 2]);
    assert!(store.check_discounts("USD", false).await.unwrap().is_empty());
    let counts: Vec<i64> =
        sqlx::query_scalar("SELECT count(*) FROM visible_bill_lines GROUP BY filing_id ORDER BY filing_id")
            .fetch_all(&store.pool())
            .await
            .unwrap();
    assert_eq!(counts, [1, 1, 2, 2, 1, 2]);
}

#[tokio::test]
async fn numbers_only_fill_missing_fields_from_saved_bills_and_receipts() {
    let store = Store::open(&database().await).await.unwrap();
    Queue::open(store.pool()).await.unwrap();
    for (i, (kind, text)) in [
        ("Receipt", "Store # 112\nReceipt No. 00-127"),
        ("Bill", "Invoice number: AB-523"),
        ("Bill", "Invoice # 001"),
        ("Receipt", "Receipt # 002"),
        ("Receipt", "Receipt # 003"),
        ("Receipt", "Receipt # 004\nReceipt # 005"),
        ("Statement", "Invoice # 006"),
        ("Receipt", "Rcpt No. 007"),
        ("Bill", "Invoice # 008"),
    ]
    .into_iter()
    .enumerate()
    {
        let id = store.take_in(&i.to_string()).await.unwrap();
        sqlx::query(
            "INSERT INTO home_papers(home,paper_id,name,media_type) VALUES('test',$1,'purchase.pdf','application/pdf')",
        )
        .bind(id)
        .execute(&store.pool())
        .await
        .unwrap();
        let mut read = made_up(&World::default(), "file:1", 1..=1);
        read.pages[0] = crate::tagger::plain_page(1, text);
        let now = store.now().await.unwrap();
        let reading = store.add_pages(id, None, &read, now).await.unwrap().unwrap();
        let tagged = Tagged {
            choices: vec![],
            by: about("prior", 1),
            paystub: None,
            guesses: vec![
                title("Saved title"),
                Guess {
                    field: Field::Kind,
                    ..title(kind)
                },
            ],
            bill: None,
            retry: id == 9,
        };
        store.add_guesses(reading, &tagged, now).await.unwrap();
    }
    store.correct(3, "test", "number", None, None).await.unwrap();
    store
        .correct(4, "test", "number", Some("corrected"), None)
        .await
        .unwrap();
    let pool = store.pool();
    sqlx::raw_sql(
        "INSERT INTO arranged_tagging(filing_id,finished_at) VALUES(2,now());
         INSERT INTO arranged_guesses(filing_id,field,state,value,sure) VALUES(2,'kind','found','Bill',1);
         INSERT INTO guesses(tagging_id,field,state,value,sure) VALUES(5,'number','found','existing',1)",
    )
    .execute(&pool)
    .await
    .unwrap();
    let before = numbers::Counts {
        checked: 7,
        existing: 1,
        corrected: 2,
        found: 2,
    };
    assert_eq!(numbers::check(&pool, false).await.unwrap(), before);
    assert_eq!(numbers::check(&pool, true).await.unwrap(), before);
    let after = numbers::Counts {
        existing: 3,
        found: 0,
        ..before
    };
    assert_eq!(numbers::check(&pool, true).await.unwrap(), after);
    let saved: Vec<(i64, Option<String>, bool)> = sqlx::query_as(
        "SELECT filing_id,value,corrected FROM effective_fields WHERE field='number' ORDER BY filing_id",
    )
    .fetch_all(&pool)
    .await
    .unwrap();
    assert_eq!(
        saved,
        [
            (1, Some("00-127".into()), false),
            (2, Some("AB-523".into()), false),
            (3, None, true),
            (4, Some("corrected".into()), true),
            (5, Some("existing".into()), false),
        ]
    );
}

#[tokio::test]
async fn printed_dates_can_be_previewed_saved_and_previewed_again() {
    let store = Store::open(&database().await).await.unwrap();
    Queue::open(store.pool()).await.unwrap();
    for (i, (text, old, corrected)) in [
        ("April 2023", "2023-04-01", false),
        ("2023", "2023-01-01", false),
        ("04/2023", "2023-04-01", true),
        ("April 1, 2023", "2023-04-01", false),
        ("March 2023", "2023-04-01", false),
        ("2023年4月", "2023-04-01", true),
        ("2023年4月", "2023-04-01", false),
        ("April 2023", "2023-04-01", false),
        ("Form W-2\n2023", "2023-01-01", false),
        ("Pay slip\n2023\nNet pay $50.00", "2023-01-01", false),
        ("2023", "2023-01-01", false),
    ]
    .into_iter()
    .enumerate()
    {
        let id = store.take_in(&i.to_string()).await.unwrap();
        sqlx::query(
            "INSERT INTO home_papers(home,paper_id,name,media_type) VALUES('test',$1,'manual.pdf','application/pdf')",
        )
        .bind(id)
        .execute(&store.pool())
        .await
        .unwrap();
        let mut read = made_up(&World::default(), "file:1", 1..=1);
        read.pages[0] = crate::api::tests::page(1, text);
        let now = store.now().await.unwrap();
        let reading = store.add_pages(id, None, &read, now).await.unwrap().unwrap();
        let tagged = Tagged {
            choices: vec![],
            by: about("prior", 1),
            paystub: None,
            guesses: vec![
                title("Saved title"),
                Guess {
                    field: Field::Date,
                    ..title(old)
                },
            ],
            bill: None,
            retry: false,
        };
        store.add_guesses(reading, &tagged, now).await.unwrap();
        if corrected {
            store
                .correct(id, "test", "date", (id != 6).then_some(old), None)
                .await
                .unwrap();
        }
    }
    sqlx::raw_sql(
        "INSERT INTO arranged_tagging(filing_id,finished_at) VALUES(7,now());
         INSERT INTO arranged_guesses(filing_id,field,state,value,sure) VALUES(7,'date','found','2023-04-01',0.5);
         INSERT INTO guesses(tagging_id,field,state,value,sure) VALUES(11,'kind','found','Tax form',1);
         UPDATE guesses SET value=NULL,state='none' WHERE tagging_id=8 AND field='date'",
    )
    .execute(&store.pool())
    .await
    .unwrap();
    let before = store::DateChanges {
        months: vec![1, 7, 8],
        years: vec![2],
        corrected: vec![3],
    };
    assert_eq!(store.check_dates("USD", false).await.unwrap(), before);
    assert_eq!(store.check_dates("USD", true).await.unwrap(), before);
    assert_eq!(
        store.check_dates("USD", false).await.unwrap(),
        store::DateChanges {
            corrected: vec![3],
            ..Default::default()
        }
    );
    let dates: Vec<Option<String>> =
        sqlx::query_scalar("SELECT value FROM effective_fields WHERE field='date' ORDER BY filing_id")
            .fetch_all(&store.pool())
            .await
            .unwrap();
    assert_eq!(
        dates,
        [
            "2023-04",
            "2023",
            "2023-04-01",
            "2023-04-01",
            "2023-04-01",
            "",
            "2023-04",
            "2023-04",
            "2023-01-01",
            "2023-01-01",
            "2023-01-01"
        ]
        .map(|s| (!s.is_empty()).then(|| s.to_owned()))
    );
}

#[tokio::test]
async fn pay_slips_can_be_checked_once_without_a_model_or_changing_corrections() {
    let store = Store::open(&database().await).await.unwrap();
    Queue::open(store.pool()).await.unwrap();
    for name in ["slip", "cleared", "bank", "confirmed", "kind"] {
        let id = store.take_in(name).await.unwrap();
        sqlx::query(
            "INSERT INTO home_papers(home,paper_id,name,media_type) VALUES('test',$1,'example.pdf','application/pdf')",
        )
        .bind(id)
        .execute(&store.pool())
        .await
        .unwrap();
        let text = if name == "bank" {
            "Statement\nEnding balance $13.00"
        } else {
            "Pay Stub\nPay Date: 2026-03-02\nNet Pay $10.00\nDirect Deposit $10.00"
        };
        let mut read = made_up(&World::default(), "file:1", 1..=1);
        read.pages[0] = crate::api::tests::page(1, text);
        let now = store.now().await.unwrap();
        let reading = store.add_pages(id, None, &read, now).await.unwrap().unwrap();
        let tagged = Tagged {
            choices: vec![],
            paystub: None,
            by: about("prior", 1),
            guesses: vec![
                Guess {
                    field: Field::Kind,
                    ..title("Statement")
                },
                Guess {
                    field: Field::Amount,
                    sure: 0.5,
                    ..title("USD13.00")
                },
                title("Saved title"),
            ],
            bill: None,
            retry: false,
        };
        store.add_guesses(reading, &tagged, now).await.unwrap();
        store
            .correct(id, "test", "date", Some("2026-03-01"), None)
            .await
            .unwrap();
        for (field, value) in match name {
            "cleared" => vec![("amount", None)],
            "confirmed" => vec![("amount", Some("USD10.00")), ("summary", Some("The first pay"))],
            "kind" => vec![("kind", Some("Statement"))],
            _ => vec![],
        } {
            store.correct(id, "test", field, value, None).await.unwrap();
        }
    }
    for apply in [false, true] {
        let report = store.check_pay_slips("USD", apply).await.unwrap();
        assert_eq!((report.recognized, report.proved), (3, 0));
        assert_eq!(report.failed, BTreeMap::from([("gross".into(), 3)]));
        assert_eq!(report.differs, [2]);
    }
    let again = store.check_pay_slips("USD", true).await.unwrap();
    assert_eq!((again.recognized, again.proved), (0, 0));
    for id in 1..=5 {
        let slip = matches!(id, 1 | 2 | 4);
        let (_, guesses, _) = store.guesses(id).await.unwrap().unwrap();
        let guess = |field| guesses.iter().find(|g| g.field == field).unwrap();
        let amount = guess(Field::Amount);
        assert_eq!(
            amount.value.as_deref(),
            Some(if slip { "USD10.00" } else { "USD13.00" })
        );
        assert_eq!(amount.unsure(), !slip);
        assert_eq!(
            guess(Field::Kind).value.as_deref(),
            Some(if slip { "Paystub" } else { "Statement" })
        );
        assert!(guesses.contains(&title("Saved title")));
        let said = store.corrections(id, "test").await.unwrap();
        assert_eq!(said[&Field::Date].value.as_deref(), Some("2026-03-01"));
        assert_eq!(said.contains_key(&Field::Amount), matches!(id, 2 | 4));
    }
}

#[tokio::test]
async fn a_second_pay_slip_check_reaches_skipped_and_reread_papers() {
    let store = Store::open(&database().await).await.unwrap();
    let pool = store.pool();
    Queue::open(pool.clone()).await.unwrap();
    let id = store.take_in("slip").await.unwrap();
    sqlx::query(
        "INSERT INTO home_papers(home,paper_id,name,media_type,skipped)
         VALUES('first',$1,'example.pdf','application/pdf',true),('second',$1,'example.pdf','application/pdf',true)",
    )
    .bind(id)
    .execute(&pool)
    .await
    .unwrap();
    let mut read = made_up(&World::default(), "file:1", 1..=1);
    read.pages[0] = crate::api::tests::page(
        1,
        "Pay Stub\nThis Period Year to Date\nGross Pay $125 00 $250 00\nNet Pay $100 00\nNet Check $100 00\n$100.00",
    );
    let now = store.now().await.unwrap();
    let reading = store.add_pages(id, None, &read, now).await.unwrap().unwrap();
    let mut prior = crate::tagger::answer(&ToTag {
        known: vec![],
        pages: read.pages,
        total: 1,
        arrived: now.date_naive(),
        home_currency: "USD".into(),
        again: false,
        images: vec![],
    });
    prior.by = about("pay-slip", 1);
    prior.paystub = None;
    prior.guesses.retain(|g| g.field != Field::Gross);
    prior.guesses.iter_mut().find(|g| g.field == Field::Kind).unwrap().value = Some("Statement".into());
    let amount = prior.guesses.iter_mut().find(|g| g.field == Field::Amount).unwrap();
    amount.state = Found::Missing;
    amount.value = None;
    amount.sure = 0.5;
    store.add_guesses(reading, &prior, now).await.unwrap();
    sqlx::query("INSERT INTO arranged_tagging(filing_id,tagger,version,finished_at) VALUES(2,$1,'1',now())")
        .bind(crate::wire::SONNET)
        .execute(&pool)
        .await
        .unwrap();
    arranged::save_fields(&mut pool.acquire().await.unwrap(), 2, prior)
        .await
        .unwrap();
    for apply in [false, true] {
        let report = store.check_pay_slips("USD", apply).await.unwrap();
        assert_eq!((report.recognized, report.proved), (2, 2));
        assert!(report.failed.is_empty());
    }
    let again = store.check_pay_slips("USD", false).await.unwrap();
    assert_eq!((again.recognized, again.proved), (0, 0));
    let converted: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM effective_fields WHERE (field='kind' AND value='Paystub') OR (field='gross' AND value='USD125.00')",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(converted, 4);
    let proved: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM effective_fields e JOIN home_papers h ON e.filing_id=h.id
         WHERE h.skipped AND field='amount' AND value='USD100.00' AND sure>=0.8 AND NOT corrected",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(proved, 2);
}

#[tokio::test]
async fn only_old_photos_and_their_arrangements_need_new_readings() {
    let (records, _) = start().await;
    let store = &records.store;
    let pool = store.pool();
    let jpeg = include_bytes!("../../tests/papers/vet-bill.jpg");
    let mut png = std::io::Cursor::new(vec![]);
    let rgb = image::RgbImage::from_pixel(45, 33, image::Rgb([11, 70, 180]));
    rgb.write_to(&mut png, image::ImageFormat::Png).unwrap();
    let group = crate::api::photos::from_pictures(&[jpeg, png.get_ref()]).unwrap();
    for (file, name, media, total) in [
        (jpeg.as_slice(), "one.jpg", "image/jpeg", 1),
        (&group, "scan.pdf", "application/pdf", 2),
        (
            include_bytes!("../../tests/papers/manual.pdf").as_slice(),
            "scan.pdf",
            "application/pdf",
            1,
        ),
    ] {
        let hash = records.files.put(Bytes::copy_from_slice(file)).await.unwrap();
        let id = store.take_in(&hash).await.unwrap();
        sqlx::query("INSERT INTO home_papers(home,paper_id,name,media_type) VALUES('home',$1,$2,$3)")
            .bind(id)
            .bind(name)
            .bind(media)
            .execute(&pool)
            .await
            .unwrap();
        let read = made_up(
            &World {
                version: 1,
                ..World::default()
            },
            &format!("file:{total}"),
            1..=total,
        );
        store
            .add_pages(id, None, &read, store.now().await.unwrap())
            .await
            .unwrap();
    }
    sqlx::raw_sql(
        "INSERT INTO home_papers(home,name,media_type) VALUES('home','arranged',''),('home','another','');
         INSERT INTO paper_pages VALUES(4,1,2,2),(5,1,3,1);
         INSERT INTO arranged_tagging(filing_id,finished_at) VALUES(4,now()),(5,now());
         DELETE FROM jobs",
    )
    .execute(&pool)
    .await
    .unwrap();
    store.correct(1, HOME, "title", Some("My bill"), None).await.unwrap();
    let photos = crate::api::photos::backfill(&pool, records.files.as_ref())
        .await
        .unwrap();
    assert_eq!(photos, [1, 2]);
    assert_eq!(store.outdate_photos(&photos).await.unwrap(), 3);
    assert_eq!(store.outdate_photos(&photos).await.unwrap(), 0);
    assert!(
        crate::api::photos::backfill(&pool, records.files.as_ref())
            .await
            .unwrap()
            .is_empty()
    );
    assert!(store.reading(3, true).await.unwrap().is_some());
    let jobs: Vec<(String, String)> = sqlx::query_as("SELECT kind,key FROM jobs ORDER BY kind,key")
        .fetch_all(&pool)
        .await
        .unwrap();
    assert_eq!(
        jobs,
        [
            ("arranged".into(), "4".into()),
            ("paper".into(), "1".into()),
            ("paper".into(), "2".into())
        ]
    );
    let recovered: Vec<String> = sqlx::query_scalar("SELECT sha256 FROM visible_photos WHERE id=2 ORDER BY number")
        .fetch_all(&pool)
        .await
        .unwrap();
    assert_eq!(recovered[0], files::sha256(jpeg));
    let pixels = records.files.original(&recovered[1]).await.unwrap().unwrap();
    assert_eq!(image::load_from_memory(&pixels).unwrap().into_rgb8(), rgb);
    let said = store.corrections(1, HOME).await.unwrap();
    assert_eq!(said[&Field::Title].value.as_deref(), Some("My bill"));
}

#[tokio::test]
async fn the_tiles_preview_matches_visible_source_pages_but_never_queues_a_reading() -> Result<()> {
    let (records, _) = start().await;
    let store = &records.store;
    let pool = store.pool();
    let mut ids = vec![];
    for file in ["tiles:3", "read:2", "other:1"] {
        let id = put_in(&records, file).await;
        let filing: i64 = sqlx::query_scalar(
            "INSERT INTO home_papers(home,paper_id,name,media_type) VALUES('home',$1,'letter.pdf','application/pdf') RETURNING id",
        )
        .bind(id)
        .fetch_one(&pool)
        .await?;
        let mut read = made_up(&World::default(), file, 1..=pages(file));
        if file == "read:2" {
            read.pages[1].source = Source::Picture;
        }
        store.add_pages(id, None, &read, store.now().await?).await?;
        ids.push((id, filing));
    }
    sqlx::query("DELETE FROM jobs").execute(&pool).await?;
    let socket = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
    let url = format!("http://{}", socket.local_addr()?);
    let app = Router::new().route("/tiles", post(|| async { Json([2, 3]) }));
    tokio::spawn(async move { axum::serve(socket, app).await.unwrap() });
    let (found, sources) = tiles::find(&pool, records.files.as_ref(), &url).await?;
    assert_eq!(found, [ids[0].1].into());
    assert_eq!(sources, [ids[0].0]);
    assert_eq!(
        sqlx::query_scalar::<_, i64>("SELECT count(*) FROM jobs")
            .fetch_one(&pool)
            .await?,
        0
    );
    assert!(store.read_files_again(&sources, &[ids[1].1]).await.is_err());
    store.read_files_again(&sources, &[ids[0].1]).await?;
    assert!(store.reading(ids[0].0, false).await?.is_none());
    assert!(store.reading(ids[1].0, false).await?.is_some());
    assert!(store.reading(ids[2].0, false).await?.is_some());
    Ok(())
}

#[tokio::test]
async fn garbled_pages_are_found_and_only_lines_that_miss_the_total_are_made_again() {
    let (records, _) = start().await;
    let store = &records.store;
    let pool = store.pool();
    for file in ["fine:1", "garbled:1"] {
        let id = put_in(&records, file).await;
        sqlx::query(
            "INSERT INTO home_papers(home,paper_id,name,media_type) VALUES('home',$1,'photo.jpg','image/jpeg')",
        )
        .bind(id)
        .execute(&pool)
        .await
        .unwrap();
        let mut read = made_up(
            &World {
                version: 1,
                ..World::default()
            },
            file,
            1..=1,
        );
        for line in &mut read.pages[0].lines {
            line.sure = if id == 2 { 0.7 } else { 0.97 };
        }
        read.pages[0].source = page_reader::Source::Picture;
        store
            .add_pages(id, None, &read, store.now().await.unwrap())
            .await
            .unwrap();
    }
    let found = store.garbled().await.unwrap();
    assert_eq!(found.iter().map(|p| (p.id, p.number)).collect::<Vec<_>>(), [(2, 1)]);
    for (lines, again) in [(2197, false), (207, true)] {
        sqlx::raw_sql(sqlx::AssertSqlSafe(format!(
            "DELETE FROM arranged_tagging; DELETE FROM jobs; DELETE FROM arranged_guesses;
             INSERT INTO taggings(filing_id,tagger,version,made_at) VALUES(2,'haiku','1',now());
             INSERT INTO bills SELECT max(id),'USD',9999,NULL,0,'[]',false FROM taggings;
             INSERT INTO lines(paper_id,place,amount_place) SELECT 2,p,p
             FROM (VALUES ('{{\"page\":1,\"quad\":[[0,0],[1,0],[1,0.1],[0,0.1]]}}'::jsonb)) v(p);
             INSERT INTO bill_lines(tagging_id,number,line_id,kind,name,amount,place,amount_place)
             SELECT t.id,1,l.id,'tax','Tax',{lines},l.place,l.amount_place
             FROM (SELECT max(id) id FROM taggings) t,(SELECT * FROM lines ORDER BY id DESC LIMIT 1) l;
             INSERT INTO arranged_guesses VALUES(2,'amount','found','USD21.97',NULL,0.9);
             INSERT INTO arranged_tagging(filing_id,finished_at,tagger,version,line_tagging,line_pages)
             SELECT 2,now(),'sonnet','1',max(id),1 FROM taggings;
             INSERT INTO paper_rereads(filing_id,model,finished_at,used,changes) VALUES(2,'sonnet',now(),true,'{{}}')
             ON CONFLICT DO NOTHING",
        )))
        .execute(&pool)
        .await
        .unwrap();
        store.read_again(&[2]).await.unwrap();
        let jobs: Vec<(String, String)> = sqlx::query_as("SELECT kind,key FROM jobs ORDER BY kind,key")
            .fetch_all(&pool)
            .await
            .unwrap();
        let mut expected = vec![("paper".to_owned(), "2".to_owned())];
        if again {
            expected.insert(0, ("arranged".to_owned(), "2".to_owned()));
        }
        assert_eq!(jobs, expected);
        let (finished, lines): (bool, bool) = sqlx::query_as(
            "SELECT finished_at IS NOT NULL,line_tagging IS NOT NULL FROM arranged_tagging WHERE filing_id=2",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!((finished, lines), (true, !again), "the answer of Sonnet stays");
    }
}

#[tokio::test]
async fn what_stands_on_a_photo_moves_along_to_its_scan() {
    let (records, _) = start().await;
    let mut records = Arc::into_inner(records).unwrap();
    let pool = records.store.pool();
    let hash = records.files.put(Bytes::from_static(b"a photo")).await.unwrap();
    let id = records.store.take_in(&hash).await.unwrap();
    sqlx::query("INSERT INTO home_papers(home,paper_id,name,media_type) VALUES($2,$1,'one.jpg','image/jpeg')")
        .bind(id)
        .bind(HOME)
        .execute(&pool)
        .await
        .unwrap();
    let at = |x: f32, y: f32| Place {
        page: 1,
        quad: [[x, y], [x + 0.2, y], [x + 0.2, y + 0.02], [x, y + 0.02]],
    };
    let line = |place: Place| BillLine {
        id: None,
        kind: LineKind::Item,
        name: "Tea".into(),
        quantity: None,
        unit_price: None,
        amount: 400,
        amount_place: place.clone(),
        place,
    };
    let tagged = |place: Place| Tagged {
        choices: vec![],
        paystub: None,
        by: about("tagger", 1),
        guesses: vec![title("Tea")],
        retry: false,
        bill: Some(Bill {
            currency: Some("USD".into()),
            total: None,
            difference: None,
            lines: vec![line(place)],
            unread: vec![],
            sure: false,
        }),
    };
    let read = async |version: u32| {
        let mut read = made_up(&World::default(), "file:1", 1..=1);
        read.by = about("pp-ocrv6-small", version);
        let now = records.store.now().await.unwrap();
        (
            records.store.add_pages(id, None, &read, now).await.unwrap().unwrap(),
            now,
        )
    };
    let (photo, then) = read(2).await;
    let first = tagged(at(0.4, 0.5));
    records.store.add_guesses(photo, &first, then).await.unwrap();
    for (field, place) in [("title", at(0.4, 0.3)), ("sender", at(0.4, 0.01))] {
        let store = &records.store;
        store
            .correct(id, HOME, field, Some("Mine"), Some(&place))
            .await
            .unwrap();
    }
    sqlx::query("INSERT INTO reread_choices SELECT id,'date','2026-12-29',$1 FROM home_papers")
        .bind(sqlx::types::Json(at(0.4, 0.4)))
        .execute(&pool)
        .await
        .unwrap();
    let (scan, now) = read(3).await;
    records.reader = "http://127.0.0.1:1".into();
    assert!(records.moved(id, scan).await.is_err());
    let app = Router::new().route(
        "/marks",
        post(|Query(ask): Query<BTreeMap<String, String>>, file: Bytes| async move {
            assert_eq!((ask["page"].as_str(), &file[..]), ("1", b"a photo".as_slice()));
            let quads: Vec<Quad> = serde_json::from_str(&ask["quads"]).unwrap();
            let moved = quads
                .into_iter()
                .map(|q| (q[0][1] > 0.1).then(|| q.map(|[x, y]| [x * 2. - 0.5, y * 0.5])));
            Json(moved.collect::<Vec<_>>())
        }),
    );
    let socket = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    records.reader = format!("http://{}", socket.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(socket, app).await.unwrap() });
    let moved = records.moved(id, scan).await.unwrap();
    records
        .store
        .add_guesses_and_move(scan, &tagged(at(0.3, 0.25)), now, &moved)
        .await
        .unwrap();
    assert!(records.moved(id, scan).await.unwrap().is_empty(), "only once");
    let left: Vec<Option<f64>> = sqlx::query_scalar(
        "SELECT round((place->'quad'->0->>1)::numeric,2)::double precision FROM (
            SELECT 1 AS n,place FROM corrections WHERE field='title'
            UNION ALL SELECT 2,place FROM corrections WHERE field='sender'
            UNION ALL SELECT 3,place FROM lines UNION ALL SELECT 4,amount_place FROM lines
            UNION ALL SELECT 5,place FROM reread_choices) x ORDER BY n",
    )
    .fetch_all(&pool)
    .await
    .unwrap();
    assert_eq!(
        left,
        [Some(0.15), None, Some(0.25), Some(0.25), Some(0.2)],
        "and the line is still one line"
    );
    let tables: Vec<String> = sqlx::query_scalar(
        "SELECT table_name||'.'||column_name FROM information_schema.columns JOIN information_schema.tables t USING(table_schema,table_name)
         WHERE table_schema=current_schema() AND table_type='BASE TABLE' AND column_name LIKE '%place' ORDER BY 1",
    )
    .fetch_all(&pool)
    .await
    .unwrap();
    // Guesses come with each reading, and the place of a total is not shown.
    let stay = ["bills.total_place", "guesses.place"];
    for table in tables.iter().filter(|table| !stay.contains(&table.as_str())) {
        assert!(
            include_str!("marks.rs").contains(&format!("'{table}'")),
            "{table} has to move along too"
        );
    }
    assert!(tables.len() > stay.len());
    let values = records.store.corrections(id, HOME).await.unwrap();
    assert_eq!(values[&Field::Sender].value.as_deref(), Some("Mine"));
}

#[tokio::test]
async fn a_correction_outlives_new_guesses_and_the_same_file_coming_again() {
    let (records, _) = start().await;
    let paper = put_in(&records, "bill:1").await;
    work(&records).await;
    records
        .store
        .correct(paper, HOME, "title", Some("Vet"), None)
        .await
        .unwrap();
    records
        .store
        .correct(paper, "another", "title", Some("Not ours"), None)
        .await
        .unwrap();
    assert_eq!(put_in(&records, "bill:1").await, paper);
    records.store.outdate(true).await.unwrap();
    work(&records).await;
    let said = records.store.corrections(paper, HOME).await.unwrap();
    assert_eq!(said[&Field::Title].value.as_deref(), Some("Vet"));
}

#[tokio::test]
async fn temporary_guesses_are_replaced_without_losing_the_correction() {
    let (records, world) = start().await;
    world.lock().unwrap().fallback = true;
    let id = put_in(&records, "letter:1").await;
    assert_eq!(work(&records).await, 1);
    let pool = records.store.pool();
    let temporary = records.store.guesses(id).await.unwrap().unwrap();
    assert_eq!(temporary.0["name"], "rules");
    assert_eq!(temporary.0["retry"], true);
    records
        .store
        .correct(id, HOME, "title", Some("Vet"), None)
        .await
        .unwrap();
    for fallback in [true, false] {
        world.lock().unwrap().fallback = fallback;
        let updated = sqlx::query("UPDATE jobs SET due_at = now() WHERE kind='paper' AND due_at > now()")
            .execute(&pool)
            .await
            .unwrap();
        assert_eq!(updated.rows_affected(), 1);
        assert_eq!(work(&records).await, 1);
    }
    let count: i64 = sqlx::query_scalar("SELECT count(*) FROM taggings")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(count, 2);
    assert_eq!(world.lock().unwrap().looks, 1);
    let result = paper(State(records), Path(id)).await.ok().unwrap();
    let body = axum::body::to_bytes(result.into_body(), 65536).await.unwrap();
    let result: Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(result["tagger"]["retry"], false);
    assert_eq!(result["values"][0]["value"], "Vet");
    assert_eq!(result["values"][0]["guessed"], "Title of letter by 1");
}

#[tokio::test]
async fn guesses_for_the_time_being_do_not_hide_better_ones() {
    let (records, world) = start().await;
    let id = put_in(&records, "letter:1").await;
    work(&records).await;
    // Everything is tagged again after an improvement, and Claude is away.
    world.lock().unwrap().fallback = true;
    records.store.outdate(false).await.unwrap();
    work(&records).await;
    assert_eq!(told(&records, id).await.as_deref(), Some("Title of letter by 1"));
    world.lock().unwrap().fallback = false;
    sqlx::query("UPDATE jobs SET due_at = now()")
        .execute(&records.store.pool())
        .await
        .unwrap();
    assert_eq!(work(&records).await, 1);
    let tagged: i64 = sqlx::query_scalar("SELECT count(*) FROM taggings WHERE NOT retry")
        .fetch_one(&records.store.pool())
        .await
        .unwrap();
    assert_eq!(tagged, 2);
}

#[tokio::test]
async fn a_paper_that_never_gets_an_answer_is_tried_ever_more_seldom() {
    let (records, world) = start().await;
    world.lock().unwrap().fallback = true;
    put_in(&records, "letter:1").await;
    let pool = records.store.pool();
    for (waited, minutes) in [(0, 1), (1, 60), (61, 61), (300, 300), (60_000, 1440)] {
        sqlx::query("UPDATE taggings SET made_at = now() - make_interval(mins => $1)")
            .bind(waited)
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("UPDATE jobs SET due_at = now()")
            .execute(&pool)
            .await
            .unwrap();
        assert_eq!(work(&records).await, 1);
        let next: f64 = sqlx::query_scalar("SELECT (extract(epoch FROM due_at - now()) / 60)::float8 FROM jobs")
            .fetch_one(&pool)
            .await
            .unwrap();
        assert!((next - f64::from(minutes)).abs() < 0.5, "{next} and not {minutes}");
    }
    assert_eq!(world.lock().unwrap().again, [false, true, true, true, true]);
}

#[tokio::test]
async fn lines_are_a_question_when_a_person_says_another_total() {
    let (records, _) = start().await;
    let id = put_in(&records, "bill:1").await;
    work(&records).await;
    let place = Place {
        page: 1,
        quad: [[0.1, 0.2], [0.9, 0.2], [0.9, 0.22], [0.1, 0.22]],
    };
    let tagged = Tagged {
        choices: vec![],
        paystub: None,
        by: about("tagger", 1),
        guesses: vec![title("Dinner")],
        retry: false,
        bill: Some(Bill {
            currency: Some("EUR".into()),
            lines: vec![BillLine {
                id: None,
                kind: LineKind::Item,
                name: "Soup".into(),
                quantity: None,
                unit_price: None,
                amount: 1800,
                place: place.clone(),
                amount_place: place.clone(),
            }],
            total: Some(Printed { amount: 1800, place }),
            difference: Some(0),
            unread: vec![],
            sure: true,
        }),
    };
    let store = &records.store;
    let reading = store.reading(id, true).await.unwrap().unwrap().id;
    store
        .add_guesses(reading, &tagged, store.now().await.unwrap())
        .await
        .unwrap();
    for (said, unsure) in [(None, false), (Some("EUR18.00"), false), (Some("EUR21.00"), true)] {
        if said.is_some() {
            store.correct(id, HOME, "amount", said, None).await.unwrap();
        }
        let shown = paper(State(records.clone()), Path(id)).await.ok().unwrap();
        let shown = axum::body::to_bytes(shown.into_body(), 65536).await.unwrap();
        let shown: Value = serde_json::from_slice(&shown).unwrap();
        assert_eq!(shown["bill"]["unsure"], unsure, "{said:?}");
    }
}

#[tokio::test]
async fn the_lines_of_a_bill_are_kept_as_they_were_read() {
    let (records, world) = start().await;
    let paper = put_in(&records, "bill:1").await;
    let store = &records.store;
    let now = store.now().await.unwrap();
    let read = made_up(&world.lock().unwrap(), "bill:1", 1..=1);
    let reading = store.add_pages(paper, None, &read, now).await.unwrap().unwrap();
    let place = |top: f32| Place {
        page: 1,
        quad: [[0.1, top], [0.9, top], [0.9, top + 0.02], [0.1, top + 0.02]],
    };
    let line = |kind, name: &str, amount, top| BillLine {
        id: None,
        kind,
        name: name.into(),
        quantity: Some("2".into()),
        unit_price: None,
        amount,
        place: place(top),
        amount_place: place(top),
    };
    let bill = Bill {
        currency: Some("EUR".into()),
        lines: vec![
            line(LineKind::Item, "Soup", 1800, 0.2),
            line(LineKind::Discount, "Card", -200, 0.3),
        ],
        total: Some(Printed {
            amount: 1700,
            place: place(0.5),
        }),
        difference: Some(-100),
        unread: vec![place(0.4)],
        sure: false,
    };
    let keep = async |bill: &Bill| {
        let tagged = Tagged {
            choices: vec![],
            paystub: None,
            by: about("tagger", 1),
            guesses: vec![title("Dinner")],
            bill: Some(bill.clone()),
            retry: false,
        };
        store.add_guesses(reading, &tagged, now).await.unwrap();
        let mut kept = store.guesses(paper).await.unwrap().unwrap().2.unwrap();
        let ids: Vec<i64> = kept.lines.iter_mut().map(|l| l.id.take().unwrap()).collect();
        assert_eq!(&kept, bill);
        ids
    };
    let first = keep(&bill).await;
    // Another tagger finds one line more, reads another name, and sees the rest a bit higher.
    let later = Bill {
        lines: vec![
            line(LineKind::Item, "Onion soup", 1850, 0.195),
            line(LineKind::Item, "Bread", 300, 0.25),
            line(LineKind::Discount, "Card", -200, 0.295),
        ],
        sure: true,
        ..bill.clone()
    };
    let second = keep(&later).await;
    assert_eq!([second[0], second[2]], first[..], "they are the same lines");
    assert!(!first.contains(&second[1]));
    assert_eq!(keep(&bill).await, first);
    assert_eq!(keep(&later).await, second);
}

#[tokio::test]
async fn the_same_file_can_come_twice_at_once() {
    let (records, _) = start().await;
    let pool = records.store.pool();
    let mut first = pool.begin().await.unwrap();
    let id: i64 = sqlx::query_scalar("INSERT INTO papers (sha256) VALUES ('same') RETURNING id")
        .fetch_one(&mut *first)
        .await
        .unwrap();
    let second = tokio::spawn(async move { records.store.take_in("same").await });
    // The second one waits for the first.
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert!(!second.is_finished());
    first.commit().await.unwrap();
    assert_eq!(second.await.unwrap().unwrap(), id);
}

#[tokio::test]
async fn a_store_that_is_off_is_waited_for_and_a_lost_or_damaged_file_is_told() {
    let (records, world) = start().await;
    let paper = put_in(&records, "bill:1").await;
    world.lock().unwrap().off = true;
    assert!(matches!(records.understand(paper).await, Err(Trouble::Outage(_))));
    {
        let mut world = world.lock().unwrap();
        world.off = false;
        *world.files.values_mut().next().unwrap() = Bytes::from("bill:2");
    }
    assert!(matches!(records.understand(paper).await, Err(Trouble::Failed(why)) if why.contains("damaged")));
    world.lock().unwrap().files.clear();
    assert!(
        matches!(records.understand(paper).await, Err(Trouble::Failed(why)) if why.contains("not in the file store"))
    );
}

#[test]
fn a_correction_needs_the_form_of_its_field() {
    for (field, value) in [
        (Field::Date, "2026-12-17"),
        (Field::Amount, "USD286.40"),
        (Field::Amount, "JPY8642"),
        (Field::Amount, "EUR-2.00"),
        (Field::Kind, "Manual"),
        (Field::Sender, "みなと市役所"),
    ] {
        assert_eq!(check(field, value), Ok(()), "{value}");
    }
    for (field, value) in [
        (Field::Date, "12/17/2026"),
        (Field::Amount, "$286.40"),
        (Field::Amount, "USD286.4"),
        (Field::Amount, "USD"),
        (Field::Amount, "USD1.2."),
        (Field::Amount, "JPY12.99"),
        (Field::Kind, "Bil"),
    ] {
        assert!(check(field, value).is_err(), "{value}");
    }
}
