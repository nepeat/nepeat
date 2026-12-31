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
    uploads::parts::make(pool, &files, Some((&Client::new(), &reader)), job).await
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
    assert!(off.is_err());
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
