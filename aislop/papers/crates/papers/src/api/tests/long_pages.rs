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
    if photos == [photo(20), photo(10)] {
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

    async fn picture(&self, hash: &str, number: u32, _thumb: bool, original: bool) -> anyhow::Result<Bytes> {
        assert!(original && number == 1);
        Ok(self.original(hash).await?.unwrap())
    }
}

async fn start(pool: &PgPool, folder: &tempfile::TempDir) -> Hands {
    let reader = search_tests::listen(Router::new().route("/stitch", post(stitch))).await;
    let home = Home {
        name: "test".into(),
        pool: pool.clone(),
        files: Arc::new(Stored(Folder(folder.path().into()))),
        reader: Some(reader),
        zone: "UTC".into(),
        local: true,
        tagger: None,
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

    async fn finish(&self, pool: &PgPool, sent: &Value, pages: &[Page]) -> Value {
        let job = sent["job"].as_str().unwrap();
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
        assert_eq!(status["joined"], sent["joined"]);
        assert_eq!(status["state"], "done");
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
    assert_eq!(first["joined"], true);
    let one = api.finish(&pool, &first, &[page(1, "First")]).await;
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
    assert_eq!(again["papers"][0]["id"], one["id"]);
    let second = api.send_form(form(80), 202).await;
    let two = api.finish(&pool, &second, &[page(1, "Second")]).await;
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
        form(40).text("starts", "[2]"),
        form(40).text("long_page", "true"),
        photos(2).text("long_page", "sometimes"),
        form(40).part("file", Part::bytes(b"%PDF-1.7".as_slice()).file_name("cover.pdf")),
    ] {
        api.send_form(invalid, 400).await;
    }
    let sent = api.send_form(photos(2).text("long_page", "true"), 202).await;
    assert_eq!(sent["joined"], false);
    let paper = api.finish(&pool, &sent, &[page(1, "One"), page(2, "Two")]).await;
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
    let other = api.finish(&pool, &other, &[page(1, "One"), page(2, "Two")]).await;
    assert_ne!(other["id"], paper["id"]);
    let id = other["id"].as_str().unwrap();
    assert_eq!(api.bytes(&format!("{id}/pages/2/original")).await, photo(50));
}
