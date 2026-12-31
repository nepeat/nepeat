use super::*;
use crate::files::Folder;

fn photo(shade: u8) -> Vec<u8> {
    let mut bytes = vec![];
    let image = image::GrayImage::from_pixel(16, 32, image::Luma([shade]));
    image::codecs::jpeg::JpegEncoder::new(&mut bytes)
        .encode_image(&image)
        .unwrap();
    bytes
}

fn part(shade: u8) -> Part {
    Part::bytes(photo(shade)).file_name(format!("{shade}.jpg"))
}

fn form(original: u8) -> Form {
    Form::new()
        .part("file", part(20))
        .part("original", part(original))
        .part("file", part(10))
        .text("long_page", "true")
}

async fn stitch(bytes: Bytes) -> impl IntoResponse {
    let mut photos = vec![];
    let mut input = &bytes[..];
    while !input.is_empty() {
        let (length, rest) = input.split_at(4);
        let (photo, rest) = rest.split_at(u32::from_le_bytes(length.try_into().unwrap()) as usize);
        photos.push(photo);
        input = rest;
    }
    if photos.len() == 2 && photos[0] != photo(0) && photos[1] == photo(10) {
        ([(header::CONTENT_TYPE, "image/jpeg")], photo(30)).into_response()
    } else {
        StatusCode::UNPROCESSABLE_ENTITY.into_response()
    }
}

struct Stored(Folder);

#[async_trait]
impl Files for Stored {
    async fn put(&self, content: Bytes) -> anyhow::Result<String> {
        self.0.put(content).await
    }

    async fn original(&self, hash: &str) -> anyhow::Result<Option<Bytes>> {
        self.0.original(hash).await
    }

    async fn picture(&self, hash: &str, number: u32, _thumb: bool, version: &str) -> anyhow::Result<Bytes> {
        assert!(version == "1" && number == 1);
        Ok(self.original(hash).await?.unwrap())
    }
}

/// Has the photos of an upload joined, as the records service does.
async fn join(pool: &PgPool, folder: &tempfile::TempDir, sent: &Value) -> anyhow::Result<()> {
    let reader = search_tests::listen(Router::new().route("/stitch", post(stitch))).await;
    let job = sent["job"].as_str().unwrap();
    let files = Folder(folder.path().into());
    Ok(uploads::parts::make(pool, &files, Some((&Client::new(), &reader)), job).await?)
}

async fn waiting(pool: &PgPool) -> Vec<String> {
    sqlx::query_scalar("SELECT key FROM jobs WHERE kind='join' ORDER BY added_at")
        .fetch_all(pool)
        .await
        .unwrap()
}

async fn start(pool: &PgPool, folder: &tempfile::TempDir) -> Hands {
    let home = Home {
        name: "test".into(),
        pool: pool.clone(),
        files: Arc::new(Stored(Folder(folder.path().into()))),
        zone: "UTC".into(),
        local: true,
        tagger: None,
        inventory: None,
    };
    Hands {
        api: serve(home, true).await,
        client: Client::new(),
    }
}

impl Hands {
    async fn send_form(&self, form: Form, code: u16) -> Value {
        response(self.client.post(format!("{}/uploads", self.api)).multipart(form), code).await
    }

    async fn bytes(&self, path: &str) -> Bytes {
        let file = self
            .client
            .get(format!("{}/papers/{path}", self.api))
            .send()
            .await
            .unwrap();
        assert_eq!(file.status(), 200);
        file.bytes().await.unwrap()
    }

    async fn finish(&self, pool: &PgPool, folder: &tempfile::TempDir, sent: &Value, pages: &[Page]) -> Value {
        let job = sent["job"].as_str().unwrap();
        assert_eq!(*sent, json!({"job":job,"state":"waiting","papers":[]}));
        assert!(waiting(pool).await.iter().any(|key| key == job));
        assert_eq!(self.get(&format!("uploads/{job}")).await, *sent);
        join(pool, folder, sent).await.unwrap();
        let id = sqlx::query_scalar(
            "SELECT paper_id FROM home_papers h JOIN upload_parts p ON p.filing_id=h.id WHERE p.job=$1",
        )
        .bind(job)
        .fetch_one(pool)
        .await
        .unwrap();
        let mut tx = pool.begin().await.unwrap();
        reading(&mut tx, id, pages, &[]).await;
        tx.commit().await.unwrap();
        let status = self.get(&format!("uploads/{job}")).await;
        assert_eq!(status["state"], "done");
        assert_eq!(status["joined"], pages.len() == 1);
        let id = status["papers"][0]["id"].as_str().unwrap();
        self.get(&format!("papers/{id}")).await
    }
}

#[tokio::test]
async fn the_same_scan_with_different_originals_keeps_both_sets_through_a_join_and_split() {
    let pool = database("long_page").await;
    let folder = tempfile::tempdir().unwrap();
    let api = start(&pool, &folder).await;
    let first = api.send_form(form(40), 202).await;
    let one = api.finish(&pool, &folder, &first, &[page(1, "First")]).await;
    assert_eq!(one["pages"], 1);
    assert_eq!(one["joined"], true);
    assert_eq!(one["photos"], json!([1, 2]));
    assert_eq!(one["photoPages"], json!([1, 1]));
    assert_eq!(api.bytes("1/pages/1/original").await, photo(40));
    assert_eq!(api.bytes("1/pages/2?size=full&original=true").await, photo(10));
    let scan = api.bytes("1/original").await;
    assert!(scan.starts_with(&photo(30)));
    assert!(image::load_from_memory(&scan).is_ok());
    assert_eq!(page_reader::media_type(&scan), Some("image/jpeg"));
    let again = api.send_form(form(40), 202).await;
    join(&pool, &folder, &again).await.unwrap();
    let again = api.get(&format!("uploads/{}", again["job"].as_str().unwrap())).await;
    assert_eq!(again["papers"][0]["id"], one["id"]);
    let second = api.send_form(form(80), 202).await;
    let two = api.finish(&pool, &folder, &second, &[page(1, "Second")]).await;
    assert_ne!(one["id"], two["id"]);
    let join = api
        .arrange(json!({
            "action":"join", "papers":[api.revision(&one["id"]).await, api.revision(&two["id"]).await],
            "order":[{"id":two["id"],"page":1},{"id":one["id"],"page":1}]
        }))
        .await;
    let id = join["papers"][0]["id"].as_str().unwrap();
    let mixed = api.get(&format!("papers/{id}")).await;
    assert_eq!(mixed["photos"], json!([1, 3, 2, 4]));
    assert_eq!(mixed["photoPages"], json!([1, 1, 2, 2]));
    for (index, shade) in [(1, 80), (2, 40), (3, 10), (4, 10)] {
        assert_eq!(api.bytes(&format!("{id}/pages/{index}/original")).await, photo(shade));
    }
    let split = api
        .arrange(json!({
            "action":"split", "paper":api.revision(&mixed["id"]).await, "starts":[2], "keep":1
        }))
        .await;
    let back = split["papers"][1]["id"].as_str().unwrap();
    assert_eq!(api.bytes(&format!("{back}/pages/1/original")).await, photo(40));
    assert_eq!(api.bytes(&format!("{back}/pages/2/original")).await, photo(10));
    response(api.client.get(format!("{}/papers/{id}/pages/3/original", api.api)), 404).await;
}

#[tokio::test]
async fn only_one_group_of_overlapping_photos_can_become_a_long_page() {
    let pool = database("no_match").await;
    let folder = tempfile::tempdir().unwrap();
    let api = start(&pool, &folder).await;
    let photos = |n| (0..n).fold(Form::new(), |form, i| form.part("file", part(i)));
    for invalid in [
        photos(1).text("long_page", "true"),
        photos(11).text("long_page", "true"),
        photos(11).text("long_page", "true").text("more", "true"),
        form(40).text("starts", "[2]"),
        form(40).text("long_page", "true"),
        photos(2).text("long_page", "sometimes"),
        form(40).part("file", Part::bytes(b"%PDF-1.7".as_slice()).file_name("cover.pdf")),
    ] {
        api.send_form(invalid, 400).await;
    }
    let sent = api.send_form(photos(2).text("long_page", "true"), 202).await;
    let paper = api
        .finish(&pool, &folder, &sent, &[page(1, "One"), page(2, "Two")])
        .await;
    assert_eq!(paper["pages"], 2);
    assert_eq!(paper["photos"], json!([1, 2]));
    assert!(paper.get("joined").is_none());
    assert_eq!(api.bytes("1/pages/1/original").await, photo(0));
    assert_eq!(api.bytes("1/pages/2/original").await, photo(1));
    assert!(page_reader::photo_group(&api.bytes("1/original").await));
    let normal = api.send_form(photos(2), 202).await;
    assert!(normal.get("joined").is_none());
    let changed = photos(2).part("original", part(50)).text("long_page", "true");
    let other = api.send_form(changed, 202).await;
    let other = api
        .finish(&pool, &folder, &other, &[page(1, "One"), page(2, "Two")])
        .await;
    assert_ne!(other["id"], paper["id"]);
    let id = other["id"].as_str().unwrap();
    assert_eq!(api.bytes(&format!("{id}/pages/2/original")).await, photo(50));
}

#[tokio::test]
async fn photo_limit_applies_to_the_request_and_to_the_letter_across_requests() {
    let pool = database("photo_count").await;
    let folder = tempfile::tempdir().unwrap();
    let api = start(&pool, &folder).await;
    let photos = |n| (0..n).fold(Form::new(), |form, _| form.part("file", part(20)));
    let too_many = api.send_form(photos(201).text("starts", "[101]"), 413).await;
    assert!(too_many["error"].as_str().unwrap().contains("Split"));
    assert_eq!(fs::read_dir(folder.path()).unwrap().count(), 0);
    let sent = api.send_form(photos(199).text("more", "true"), 202).await;
    let last = |n| {
        photos(n)
            .text("job", sent["job"].as_str().unwrap().to_owned())
            .text("first", "200")
    };
    assert_eq!(api.send_form(last(2), 413).await, too_many);
    assert_eq!(api.send_form(last(1), 202).await, sent);
}

#[tokio::test]
#[ignore = "assembles over 128 MiB of invented pixels"]
async fn the_last_part_must_fit_with_all_the_earlier_photos() {
    use image::{
        ImageEncoder,
        codecs::png::{CompressionType, FilterType, PngEncoder},
    };

    let pool = database("expanded_parts").await;
    let folder = tempfile::tempdir().unwrap();
    let api = start(&pool, &folder).await;
    let mut rng = 42_u32;
    let mut pixels = vec![0_u8; 4096 * 4096 * 3];
    for i in 3..pixels.len() {
        rng ^= rng << 13;
        rng ^= rng >> 17;
        rng ^= rng << 5;
        pixels[i] = pixels[i - 3].wrapping_add((rng & 7) as u8);
    }
    let mut png = vec![];
    PngEncoder::new_with_quality(&mut png, CompressionType::Default, FilterType::Sub)
        .write_image(&pixels, 4096, 4096, image::ExtendedColorType::Rgb8)
        .unwrap();
    let mut stream = lopdf::Stream::new(lopdf::Dictionary::new(), pixels);
    stream.compress().unwrap();
    let raw = 3 * (png.len() + 1);
    let expanded = 3 * stream.content.len();
    println!("Three PNGs: {raw} bytes, {expanded} bytes of PDF image streams");
    assert!(raw < MAX_UPLOAD_BYTES && expanded > 128 << 20);
    let image = |number: u8| {
        let mut file = png.clone();
        file.push(number);
        file
    };
    let send = |number: u8, more: bool| {
        Form::new()
            .text("more", more.to_string())
            .text("first", number.to_string())
            .part("file", Part::bytes(image(number)).file_name("gradient.png"))
    };
    let first = api.send_form(send(1, true), 202).await;
    let job = first["job"].as_str().unwrap();
    api.send_form(send(2, true).text("job", job.to_owned()), 202).await;
    let refused = api.send_form(send(3, false).text("job", job.to_owned()), 413).await;
    assert!(refused["error"].as_str().unwrap().contains("Split"));
    let counts: (i64, i64) = sqlx::query_as("SELECT (SELECT count(*) FROM upload_photos),(SELECT count(*) FROM jobs)")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(counts, (2, 0));
    assert_eq!(fs::read_dir(folder.path()).unwrap().count(), 2);

    let files = Folder(folder.path().into());
    let hash = files.put(image(3).into()).await.unwrap();
    sqlx::query("INSERT INTO upload_photos SELECT job,3,$1,name,media_type,bytes FROM upload_photos WHERE number=1")
        .bind(hash)
        .execute(&pool)
        .await
        .unwrap();
    let result = uploads::parts::make(&pool, &files, None, job).await;
    assert!(
        matches!(result, Err(crate::records::Trouble::Rejected(message)) if message.contains("Assembled document too large"))
    );
    assert_eq!(
        sqlx::query_scalar::<_, i64>("SELECT count(*) FROM upload_photos")
            .fetch_one(&pool)
            .await
            .unwrap(),
        3
    );
}

#[tokio::test]
async fn final_part_checks_the_previous_photos_and_worker_distinguishes_outages_from_bad_files() {
    use crate::records::Trouble;

    let pool = database("bad_parts").await;
    let folder = tempfile::tempdir().unwrap();
    let files = Folder(folder.path().into());
    let api = start(&pool, &folder).await;
    let first = api
        .send_form(Form::new().part("file", part(20)).text("more", "true"), 202)
        .await;
    let job = first["job"].as_str().unwrap();
    let broken = files.put(Bytes::from_static(b"not a picture")).await.unwrap();
    sqlx::query("UPDATE upload_photos SET sha256=$1")
        .bind(&broken)
        .execute(&pool)
        .await
        .unwrap();
    let last = Form::new()
        .part("file", part(40))
        .text("job", job.to_owned())
        .text("first", "2");
    api.send_form(last, 415).await;
    let make = || uploads::parts::make(&pool, &files, None, job);
    assert!(matches!(make().await, Err(Trouble::Rejected(_))));
    fs::write(folder.path().join(&broken), b"damaged").unwrap();
    assert!(matches!(make().await, Err(Trouble::Rejected(_))));
    let resend = || {
        Form::new()
            .part("file", part(40))
            .text("job", job.to_owned())
            .text("first", "2")
    };
    assert!(
        api.send_form(resend(), 422).await["error"]
            .as_str()
            .unwrap()
            .contains("Try again")
    );
    fs::remove_file(folder.path().join(&broken)).unwrap();
    assert!(matches!(make().await, Err(Trouble::Rejected(_))));
    api.send_form(resend(), 422).await;
    let off = Folder(folder.path().join("missing"));
    assert!(matches!(
        uploads::parts::make(&pool, &off, None, job).await,
        Err(Trouble::Outage(_))
    ));
}

#[tokio::test]
async fn the_queue_retries_a_reader_error_but_stops_for_a_damaged_photo() {
    let pool = database("photo_queue").await;
    let folder = tempfile::tempdir().unwrap();
    let files = Folder(folder.path().into());
    let api = start(&pool, &folder).await;
    let sent = api.send_form(form(70), 202).await;
    let id = sent["job"].as_str().unwrap();
    let reader =
        search_tests::listen(Router::new().route("/stitch", post(|| async { StatusCode::INTERNAL_SERVER_ERROR })))
            .await;
    let queue = job_queue::Queue::open(pool.clone()).await.unwrap();
    for damaged in [false, true] {
        if damaged {
            fs::write(folder.path().join(crate::files::sha256(&photo(70))), b"damaged").unwrap();
            sqlx::query("UPDATE jobs SET due_at=now()")
                .execute(&pool)
                .await
                .unwrap();
        }
        let job = queue
            .take(&[uploads::parts::JOIN], std::time::Duration::from_secs(60))
            .await
            .unwrap()
            .unwrap();
        let error = uploads::parts::make(&pool, &files, Some((&Client::new(), &reader)), id)
            .await
            .unwrap_err();
        queue.finish(&job, error.into()).await.unwrap();
        assert_eq!(queue.troubles().await.unwrap()[0].given_up, damaged);
        let status = api.get(&format!("uploads/{id}")).await;
        assert_eq!(status["state"], if damaged { "failed" } else { "waiting" });
    }
}

#[tokio::test]
async fn failed_photo_assembly_stops_waiting_and_keeps_the_originals() {
    let pool = database("photo_failure").await;
    let folder = tempfile::tempdir().unwrap();
    let api = start(&pool, &folder).await;
    for long in [true, false] {
        let upload = |shade| {
            if long {
                form(shade)
            } else {
                Form::new()
                    .part("file", part(shade))
                    .part("file", part(10))
                    .text("more", "false")
            }
        };
        let shade = if long { 40 } else { 80 };
        let sent = api.send_form(upload(shade), 202).await;
        let job = sent["job"].as_str().unwrap();
        sqlx::query("UPDATE jobs SET tries=2,error='private error' WHERE key=$1")
            .bind(job)
            .execute(&pool)
            .await
            .unwrap();
        assert_eq!(api.get(&format!("uploads/{job}")).await["state"], "waiting");
        sqlx::query("UPDATE jobs SET given_up=true,tries=5,error='private error' WHERE key=$1")
            .bind(job)
            .execute(&pool)
            .await
            .unwrap();
        let status = api.get(&format!("uploads/{job}")).await;
        assert_eq!(status["state"], "failed");
        assert!(status["error"].as_str().unwrap().contains("Try again"));
        assert!(!status.to_string().contains("private"));
        let kept: i64 = sqlx::query_scalar("SELECT count(*) FROM upload_photos WHERE job=$1")
            .bind(job)
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(kept, 2);
        let make = async |sent: &Value| {
            if long {
                join(&pool, &folder, sent).await.unwrap();
            } else {
                uploads::parts::make(
                    &pool,
                    &Folder(folder.path().into()),
                    None,
                    sent["job"].as_str().unwrap(),
                )
                .await
                .unwrap();
            }
        };
        make(&api.send_form(upload(50), 202).await).await;
        assert_eq!(api.get(&format!("uploads/{job}")).await["state"], "failed");
        let again = api.send_form(upload(shade), 202).await;
        assert_eq!(api.get(&format!("uploads/{job}")).await["state"], "failed");
        make(&again).await;
        let ids: Vec<i64> = sqlx::query_scalar("SELECT filing_id FROM upload_parts WHERE job IN ($1,$2)")
            .bind(job)
            .bind(again["job"].as_str().unwrap())
            .fetch_all(&pool)
            .await
            .unwrap();
        assert_eq!(ids.len(), 2);
        assert_eq!(ids[0], ids[1]);
        assert_eq!(
            sqlx::query_scalar::<_, i64>("SELECT count(*) FROM jobs WHERE given_up")
                .fetch_one(&pool)
                .await
                .unwrap(),
            0
        );
    }
}

#[tokio::test]
async fn a_split_does_not_discard_a_partial_upload() {
    let pool = database("split_partial").await;
    let folder = tempfile::tempdir().unwrap();
    let api = start(&pool, &folder).await;
    let upload = || Form::new().part("file", part(30)).part("file", part(40));
    api.send_form(upload().text("more", "true"), 202).await;
    let failed = api.send_form(upload().text("more", "false"), 202).await;
    let job = failed["job"].as_str().unwrap();
    sqlx::query("UPDATE jobs SET given_up=true,tries=5,error='stopped' WHERE key=$1")
        .bind(job)
        .execute(&pool)
        .await
        .unwrap();
    for shade in [30, 40] {
        api.send_form(Form::new().part("file", part(shade)), 202).await;
        let kept: i64 = sqlx::query_scalar("SELECT count(*) FROM upload_photos")
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(kept, 4);
        let alerted: bool = sqlx::query_scalar("SELECT EXISTS(SELECT FROM jobs WHERE key=$1 AND given_up)")
            .bind(job)
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(alerted, shade == 30);
    }
    let linked: Vec<i64> = sqlx::query_scalar("SELECT filing_id FROM upload_parts WHERE job=$1 ORDER BY position")
        .bind(job)
        .fetch_all(&pool)
        .await
        .unwrap();
    assert_eq!(linked, [1, 2]);
    assert_eq!(api.bytes("1/original").await, photo(30));
    assert_eq!(api.bytes("2/original").await, photo(40));
}

#[tokio::test]
async fn a_long_page_can_come_in_several_requests_and_waits_for_a_reader_that_is_off() {
    let pool = database("long_parts").await;
    let folder = tempfile::tempdir().unwrap();
    let api = start(&pool, &folder).await;
    let some = |shade| Form::new().part("file", part(shade)).text("long_page", "true");
    let first = api.send_form(some(70).text("more", "true"), 202).await;
    let job = first["job"].as_str().unwrap().to_owned();
    assert_eq!(first["state"], "waiting");
    assert!(waiting(&pool).await.is_empty());
    api.send_form(some(10).text("job", "another"), 404).await;
    let last = some(10).text("job", job.clone()).text("first", "2");
    let last = api.send_form(last, 202).await;
    assert_eq!(last["job"], job);
    assert_eq!(waiting(&pool).await, std::slice::from_ref(&job));
    let files = Folder(folder.path().into());
    let off = uploads::parts::make(&pool, &files, Some((&Client::new(), "http://127.0.0.1:1")), &job).await;
    assert!(matches!(off, Err(crate::records::Trouble::Outage(_))));
    for status in [StatusCode::SERVICE_UNAVAILABLE, StatusCode::BAD_REQUEST, StatusCode::OK] {
        let reader = search_tests::listen(Router::new().route("/stitch", post(move || async move { status }))).await;
        let result = uploads::parts::make(&pool, &files, Some((&Client::new(), &reader)), &job).await;
        if status == StatusCode::SERVICE_UNAVAILABLE {
            assert!(matches!(result, Err(crate::records::Trouble::Outage(_))));
        } else {
            assert!(matches!(result, Err(crate::records::Trouble::Failed(_))));
        }
    }
    let paper = api.finish(&pool, &folder, &last, &[page(1, "Whole")]).await;
    assert_eq!(paper["photoPages"], json!([1, 1]));
    assert_eq!(api.bytes("1/pages/1/original").await, photo(70));
    assert_eq!(api.bytes("1/pages/2/original").await, photo(10));
}

#[tokio::test]
async fn a_letter_of_ten_photos_in_parts_is_one_paper_also_when_parts_come_twice() {
    let pool = database("letter_parts").await;
    let folder = tempfile::tempdir().unwrap();
    let api = start(&pool, &folder).await;
    let some = |photos: std::ops::Range<u8>, more: bool| {
        let first = (photos.start + 1).to_string();
        let form = Form::new().text("more", more.to_string()).text("first", first);
        photos.fold(form, |form, i| form.part("file", part(20 * i)))
    };
    let begun = api.send_form(some(0..4, true), 202).await;
    let job = begun["job"].as_str().unwrap().to_owned();
    let on = |form: Form| form.text("job", job.clone());
    // A part in between is missing, or is a PDF.
    api.send_form(on(some(8..10, false)), 400).await;
    let pdf = Part::bytes(b"%PDF-1.7".as_slice()).file_name("cover.pdf");
    api.send_form(on(some(4..8, true)).part("file", pdf), 400).await;
    for _ in 0..2 {
        assert_eq!(api.send_form(on(some(4..8, true)), 202).await, begun);
    }
    let queued = "SELECT count(*) FROM jobs WHERE kind='letter'";
    let queued = || sqlx::query_scalar::<_, i64>(queued).fetch_one(&pool);
    assert_eq!(queued().await.unwrap(), 0);
    for _ in 0..2 {
        assert_eq!(api.send_form(on(some(8..10, false)), 202).await, begun);
        assert_eq!(queued().await.unwrap(), 1);
    }
    let files = Folder(folder.path().into());
    uploads::parts::make(&pool, &files, None, &job).await.unwrap();
    // The answer to the last part was lost, and it comes again when the letter is made.
    let again = api.send_form(on(some(8..10, false)), 202).await;
    assert_eq!(again["job"], begun["job"]);
    assert!(again.get("joined").is_none());
    uploads::parts::make(&pool, &files, None, &job).await.unwrap();

    let whole = (0..10).fold(Form::new(), |form, i| form.part("file", part(20 * i)));
    api.send_form(whole, 202).await;
    let papers: Vec<i64> = sqlx::query_scalar("SELECT id FROM home_papers")
        .fetch_all(&pool)
        .await
        .unwrap();
    assert_eq!(papers.len(), 1);
    let pages: Vec<_> = (1..=10).map(|n| page(n, "Page")).collect();
    let mut tx = pool.begin().await.unwrap();
    reading(&mut tx, 1, &pages, &[]).await;
    tx.commit().await.unwrap();
    let status = api.get(&format!("uploads/{job}")).await;
    assert_eq!(status["papers"][0]["pages"], 10);
    let id = papers[0];
    assert_eq!(
        api.get(&format!("papers/{id}")).await["photos"],
        json!((1..=10).collect::<Vec<_>>())
    );
    for i in 0..10 {
        let original = api.bytes(&format!("{id}/pages/{}/original", i + 1)).await;
        assert_eq!(original, photo(20 * i as u8));
    }
}

#[tokio::test]
async fn each_photo_of_a_long_page_comes_with_its_own_lines() {
    let pool = database("long_lines").await;
    let api = hands(&pool).await;
    seed(&pool, "one", &[page(1, "Whole"), page(2, "Next")], &[]).await;
    sqlx::query(
        "INSERT INTO photo_files(filing_id,number,sha256,name,media_type,extra_for) VALUES
         (1,1,'top','1.jpg','image/jpeg',NULL),(1,2,'camera','2.jpg','image/jpeg',1)",
    )
    .execute(&pool)
    .await
    .unwrap();
    let paper = api.get("papers/1").await;
    assert_eq!(paper["photos"], json!([1, 3]));
    assert_eq!(paper["photoPages"], json!([1, 1]));
    let layout = |number| format!("papers/1/pages/{number}/layout?size=full");
    let whole = api.get(&layout(1)).await;
    assert_eq!(whole["lines"][0]["text"], "Whole");
    assert_eq!(api.get(&layout(2)).await["lines"][0]["text"], "Next");
    let second = api.get(&format!("{}&original=true", layout(3))).await;
    assert_eq!(second["image"], "camera:1:false:true:1");
    assert_eq!(second["lines"][0]["text"], "Uncropped");
    for missing in [layout(3), format!("{}&original=true", layout(2))] {
        response(api.client.get(format!("{}/{missing}", api.api)), 404).await;
    }
}
