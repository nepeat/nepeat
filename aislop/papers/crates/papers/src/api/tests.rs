mod bills;
mod descriptions;
mod door;
mod emailed;
mod file_in;
mod long_pages;
mod removals;
mod reread;
mod second;
mod versions;
use super::*;
pub(crate) use crate::tagger::plain_page as page;
use crate::{records::text as records_text, tagger, wire::ToTag};
use async_trait::async_trait;
use axum::body::Bytes;
use page_reader::{Line, Page};
use reqwest::{
    Client,
    multipart::{Form, Part},
};
use sqlx::types::Json as DbJson;
use std::{fs, path::PathBuf, sync::Mutex, time::Instant};

mod search_tests;

pub(crate) async fn database(name: &str) -> PgPool {
    let url = env::var("TEST_DATABASE_URL").unwrap();
    let db = PgPool::connect(&url).await.unwrap();
    let schema = format!("screens_{name}_{}", std::process::id());
    sqlx::query(sqlx::AssertSqlSafe(format!("CREATE SCHEMA {schema}")))
        .execute(&db)
        .await
        .unwrap();
    let join = if url.contains('?') { '&' } else { '?' };
    let pool = PgPool::connect(&format!("{url}{join}options=-csearch_path%3D{schema}"))
        .await
        .unwrap();
    sqlx::migrate!().run(&pool).await.unwrap();
    job_queue::Queue::open(pool.clone()).await.unwrap();
    pool
}

fn question(api: &str, q: &str) -> reqwest::RequestBuilder {
    Client::new().post(format!("{api}/search")).json(&json!({"q":q}))
}

pub(crate) async fn detail_of(pool: &PgPool, name: &str, id: i64) -> Value {
    let home = Home {
        name: name.into(),
        pool: pool.clone(),
        zone: "UTC".into(),
        local: true,
        tagger: None,
        inventory: None,
        files: Arc::new(Local::default()),
    };
    let mut db = pool.acquire().await.unwrap();
    catalog::detail(&mut db, &home, id).await.ok().unwrap()
}

async fn seed(pool: &PgPool, name: &str, pages: &[Page], guesses: &[crate::wire::Guess]) -> i64 {
    let mut tx = pool.begin().await.unwrap();
    let id: i64 = sqlx::query_scalar("INSERT INTO papers(sha256) VALUES($1) RETURNING id")
        .bind(name)
        .fetch_one(&mut *tx)
        .await
        .unwrap();
    sqlx::query(
        "INSERT INTO home_papers(home,paper_id,name,media_type)
        VALUES('test',$1,'領収書.pdf','application/pdf')",
    )
    .bind(id)
    .execute(&mut *tx)
    .await
    .unwrap();
    reading(&mut tx, id, pages, guesses).await;
    tx.commit().await.unwrap();
    id
}

async fn reading(tx: &mut sqlx::PgConnection, id: i64, pages: &[Page], guesses: &[crate::wire::Guess]) {
    let reading: i64 = sqlx::query_scalar(
        "INSERT INTO readings(paper_id,reader,version,total,started_at) VALUES($1,'test','1',$2,now()) RETURNING id",
    )
    .bind(id)
    .bind(pages.len() as i32)
    .fetch_one(&mut *tx)
    .await
    .unwrap();
    for p in pages {
        sqlx::query("INSERT INTO pages(reading_id,number,text,layout) VALUES($1,$2,$3,$4)")
            .bind(reading)
            .bind(p.number as i32)
            .bind(records_text(p))
            .bind(DbJson(p))
            .execute(&mut *tx)
            .await
            .unwrap();
    }
    let tagging: i64 = sqlx::query_scalar(
        "INSERT INTO taggings(reading_id,tagger,version,made_at) VALUES($1,'test','1',now()) RETURNING id",
    )
    .bind(reading)
    .fetch_one(&mut *tx)
    .await
    .unwrap();
    for g in guesses {
        sqlx::query("INSERT INTO guesses VALUES($1,$2,$3,$4,$5,$6)")
            .bind(tagging)
            .bind(g.field.name())
            .bind(json!(g.state).as_str().unwrap())
            .bind(&g.value)
            .bind(g.sure)
            .bind(g.place.as_ref().map(DbJson))
            .execute(&mut *tx)
            .await
            .unwrap();
    }
}

#[derive(Default)]
struct Local(Mutex<Vec<Bytes>>);

#[async_trait]
impl Files for Local {
    async fn original(&self, hash: &str) -> anyhow::Result<Option<Bytes>> {
        Ok((hash == "one").then(|| Bytes::from_static(include_bytes!("../../tests/papers/manual.pdf"))))
    }
    async fn picture(&self, _: &str, _: u32, thumb: bool, version: &str) -> anyhow::Result<Bytes> {
        if matches!(version, "1" | "2") {
            return Ok("original".into());
        }
        if version == "5" {
            return Ok("new scan".into());
        }
        Ok(if thumb { "small".into() } else { "large".into() })
    }
    async fn layout(
        &self,
        hash: &str,
        number: u32,
        thumb: bool,
        original: bool,
        version: &str,
    ) -> anyhow::Result<crate::reader::Rendered> {
        use crate::reader::{Geometry, Rendered};
        Ok(Rendered {
            image: if hash == "one" {
                use base64::{Engine, prelude::BASE64_STANDARD};
                BASE64_STANDARD.encode(
                    self.picture(hash, number, thumb, if original { "1" } else { "" })
                        .await?,
                )
            } else {
                format!("{hash}:{number}:{thumb}:{original}:{version}")
            },
            other: None,
            geometry: if original && hash == "camera" {
                Geometry::Original(page(1, "      Uncropped").lines)
            } else {
                Geometry::Stored
            },
        })
    }
    async fn put(&self, content: Bytes) -> anyhow::Result<String> {
        if content.starts_with(b"%PDF-bad") {
            anyhow::bail!("private error");
        }
        let hash = if content.as_ref() == include_bytes!("../../tests/papers/manual.pdf") {
            "one"
        } else {
            "two"
        };
        self.0.lock().unwrap().push(content);
        Ok(hash.into())
    }
}

async fn serve(mut home: Home, local: bool) -> String {
    home.local = local;
    let socket = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}/api/v1", socket.local_addr().unwrap());
    tokio::spawn(async move {
        axum::serve(
            socket,
            Router::new().nest(
                "/api/v1",
                routes_with_removal(home, Arc::new(Semaphore::new(uploads::AT_ONCE)), true),
            ),
        )
        .await
        .unwrap()
    });
    url
}

async fn response(req: reqwest::RequestBuilder, status: u16) -> Value {
    let res = req.send().await.unwrap();
    assert_eq!(res.headers()["cache-control"], "private, no-store");
    let code = res.status();
    let text = res.text().await.unwrap();
    assert_eq!(code, status, "{text}");
    if status == 204 {
        assert!(text.is_empty());
        return Value::Null;
    }
    let value: Value = serde_json::from_str(&text).unwrap();
    if status >= 400 {
        assert!(value["error"].is_string());
    }
    value
}

fn contract(file: &str, samples: &[(&str, &Value)]) {
    let root = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../..");
    let mut source = fs::read_to_string(root.join("web/src/shared/types.ts")).unwrap();
    for (name, value) in samples {
        source.push_str(&format!("\n({value} satisfies {name});\n"));
    }
    fs::create_dir_all(root.join("target")).unwrap();
    fs::write(root.join("target").join(file), source).unwrap();
}

#[tokio::test]
async fn one_paystub_asks_one_question_and_gross_is_editable() {
    let pool = database("paystub_questions").await;
    let input = ToTag {
        known: vec![],
        pages: vec![page(1, "Pay Stub\nGross Pay illegible\nNet Pay $100.00")],
        total: 1,
        arrived: "2026-03-20".parse().unwrap(),
        home_currency: "USD".into(),
        again: false,
        images: vec![],
    };
    let answer = tagger::answer(&input);
    seed(&pool, "paystub", &input.pages, &answer.guesses).await;
    let hands = hands(&pool).await;
    let catalog = hands.get("catalog").await;
    assert_eq!(catalog["queue"], json!([{"id":"1","key":"amount"}]));
    let before = hands.get("papers/1").await;
    assert_eq!(before["unsure"], json!(["amount", "gross", "date", "sender"]));
    assert_eq!(catalog["papers"][0]["unsure"], before["unsure"]);
    assert_eq!(before["fields"]["gross"]["unsure"], true);
    let change = json!({"action":"correct","revision":before["revision"],"key":"gross","value":"USD125","place":null});
    response(
        hands
            .client
            .post(format!("{}/papers/1/changes", hands.api))
            .json(&change),
        200,
    )
    .await;
    let after = hands.get("papers/1").await;
    assert_eq!(after["gross"], "USD125.00");
    assert_eq!(after["amount"], "USD100.00");
    assert_eq!(after["fields"]["gross"]["corrected"], true);
}

#[tokio::test]
async fn screen_requests() {
    let pool = database("requests").await;
    let files = Arc::new(Local::default());
    let home = Home {
        name: "test".into(),
        pool: pool.clone(),
        zone: "America/Los_Angeles".into(),
        local: false,
        tagger: None,
        inventory: None,
        files: files.clone(),
    };
    let closed = serve(home.clone(), false).await;
    let client = Client::new();
    for path in [
        "catalog",
        "deleted",
        "papers/1",
        "papers/1/pages/1?size=thumb",
        "papers/1/pages/1/original",
        "papers/1/original",
        "uploads/a",
    ] {
        response(client.get(format!("{closed}/{path}")), 401).await;
    }
    for path in ["seen", "papers/1/changes", "undo/x", "uploads", "arrange", "search"] {
        response(client.post(format!("{closed}/{path}")), 401).await;
    }
    let api = serve(home.clone(), true).await;
    let get = |path: &str| client.get(format!("{api}/{path}"));
    let post = |path: &str| client.post(format!("{api}/{path}"));
    let failure = response(get("papers/5"), 404).await;
    let guesses:Vec<crate::wire::Guess> = serde_json::from_value(json!([
        {"field":"title","state":"found","value":"Washer","sure":0.92},
        {"field":"amount","state":"found","value":"EUR-2.00","sure":0.99},
        {"field":"sender","state":"found","value":"River","sure":0.3,"place":{"page":1,"quad":[[0.1,0.1],[0.4,0.1],[0.4,0.2],[0.1,0.2]]}},
        {"field":"date","state":"found","value":"2026-01-04","sure":0.99}
    ])).unwrap();
    seed(
        &pool,
        "one",
        &[page(1, "Start"), page(2, "Cleaning the filters\n水道料金 電力")],
        &guesses,
    )
    .await;
    let xml = r#"<Envelope><Cube><Cube time="2026-01-02"><Cube currency="USD" rate="1.25"/><Cube currency="JPY" rate="150"/></Cube><Cube time="2026-01-05"><Cube currency="USD" rate="1.50"/></Cube></Cube></Envelope>"#;
    rates::import(&pool, xml).await.unwrap();
    let catalog = response(get("catalog"), 200).await;
    assert_eq!(catalog["unseen"], true);
    let first = get("catalog").send().await.unwrap();
    let tag = first.headers()["etag"].clone();
    let conditional = || get("catalog").header("If-None-Match", tag.clone());
    let same = conditional().send().await.unwrap();
    assert_eq!(same.status(), 304);
    assert_eq!(same.headers()["etag"], tag);
    assert!(same.bytes().await.unwrap().is_empty());
    assert_eq!(catalog["queue"], json!([{"id":"1","key":"sender"}]));
    assert_eq!(catalog["papers"][0]["estimate"]["usd"], -2.50);
    sqlx::query("UPDATE rates SET rate=9 WHERE currency='EUR' AND day='2026-01-02'")
        .execute(&pool)
        .await
        .unwrap();
    let paper = response(get("papers/1"), 200).await;
    assert_eq!(paper["estimate"]["rate"], 1.25);
    assert_eq!(paper["fields"]["sender"]["place"]["page"], 1);
    sqlx::raw_sql(
        "INSERT INTO taggings(reading_id,tagger,version,made_at) VALUES(1,'slow','1',now()-interval '1 day');
         INSERT INTO guesses(tagging_id,field,state,value,sure) SELECT max(id),'title','found','Outdated',1 FROM taggings"
    ).execute(&pool).await.unwrap();
    let paper = response(get("papers/1"), 200).await;
    assert_eq!(paper["title"], "Washer");
    assert_eq!(response(question(&api, "outdated"), 200).await["found"], json!([]));
    let change = json!({"revision":paper["revision"],"action":"correct","key":"sender","value":"Ocean","place":null});
    let changed = response(post("papers/1/changes").json(&change), 200).await;
    response(post("papers/1/changes").json(&change), 409).await;
    let edited = response(get("papers/1"), 200).await;
    assert_eq!(edited["sender"], "Ocean");
    assert!(edited["fields"]["sender"]["place"].is_null());
    let search = |q: &str| question(&api, q);
    response(get("search?q=ocean"), 405).await;
    assert_eq!(response(search("ocean"), 200).await["found"][0]["id"], "1");
    assert_eq!(response(search("river"), 200).await["found"], json!([]));
    let undo = format!("undo/{}", changed["undo"].as_str().unwrap());
    response(post(&undo), 204).await;
    response(post(&undo), 204).await;
    let restored = response(get("papers/1"), 200).await;
    assert_eq!(restored["fields"], paper["fields"]);
    let results = response(search("filter clean"), 200).await;
    let passage = &results["found"][0]["passages"][0];
    assert_eq!(passage["page"], 2);
    assert_eq!(passage["places"].as_array().unwrap().len(), 2);
    for q in ["料金", "電力", "水道"] {
        assert_eq!(response(search(q), 200).await["found"][0]["id"], "1");
    }
    let almost = response(search("filter soap"), 200).await;
    assert!(almost["almost"][0]["off"].as_str().unwrap().contains("soap"));
    let skip = json!({"revision":restored["revision"],"action":"skip"});
    let skipped = response(post("papers/1/changes").json(&skip), 200).await;
    let hidden = response(get("catalog"), 200).await;
    assert_eq!(hidden["queue"], json!([]));
    assert_eq!(conditional().send().await.unwrap().status(), 200);
    assert_eq!(hidden["papers"][0]["unsure"], json!(["sender"]));
    response(post(&format!("undo/{}", skipped["undo"].as_str().unwrap())), 204).await;
    seed(&pool, "two", &[page(1, "Second")], &guesses).await;
    let newer = response(get("catalog"), 200).await;
    assert_eq!(newer["queue"].as_array().unwrap().len(), 2);
    let seen = json!({"through":catalog["through"]});
    response(post("seen").json(&seen), 204).await;
    assert_eq!(response(get("catalog"), 200).await["unseen"], true);
    response(post("seen").json(&json!({"through":newer["through"]})), 204).await;
    assert_eq!(response(get("catalog"), 200).await["unseen"], false);
    response(post("seen").json(&json!({"through":"999999"})), 400).await;
    let before = response(get("papers/2"), 200).await;
    let accept = json!({"action":"correct","revision":before["revision"],"key":"sender","value":"River","place":before["fields"]["sender"]["place"]});
    let token = response(post("papers/2/changes").json(&accept), 200).await;
    sqlx::raw_sql(
        "INSERT INTO taggings(reading_id,tagger,version,made_at) VALUES(2,'test','2',now());
         INSERT INTO guesses(tagging_id,field,state,value,sure) SELECT max(id),'sender','found','Canal',0.2 FROM taggings",
    )
    .execute(&pool)
    .await
    .unwrap();
    let confirmed = response(get("papers/2"), 200).await;
    assert_eq!(confirmed["sender"], "River");
    assert_eq!(confirmed["fields"]["sender"]["corrected"], true);
    assert_eq!(confirmed["fields"]["sender"]["choices"][0]["value"], "Canal");
    assert_eq!(confirmed["fields"]["sender"]["place"]["page"], 1);
    let clear = json!({"action":"correct","revision":confirmed["revision"],"key":"sender","value":null,"place":null});
    let (a, b) = tokio::join!(
        post("papers/2/changes").json(&clear).send(),
        post("papers/2/changes").json(&clear).send()
    );
    let mut responses = [a.unwrap(), b.unwrap()];
    responses.sort_by_key(|r| r.status());
    let [ok, conflict] = responses;
    assert_eq!(conflict.status(), 409);
    assert_eq!(ok.status(), 200);
    let cleared: Value = ok.json().await.unwrap();
    response(post(&format!("undo/{}", token["undo"].as_str().unwrap())), 409).await;
    assert_eq!(
        response(get("papers/2"), 200).await["fields"]["sender"]["state"],
        "none"
    );
    response(post(&format!("undo/{}", cleared["undo"].as_str().unwrap())), 204).await;
    assert_eq!(response(get("papers/2"), 200).await["fields"], confirmed["fields"]);
    for (kind, kept) in [("recipe", "recipe"), ("bill", "Bill")] {
        let revision = &response(get("papers/2"), 200).await["revision"];
        let change = json!({"action":"correct","revision":revision,"key":"kind","value":kind,"place":null});
        let changed = response(post("papers/2/changes").json(&change), 200).await;
        assert_eq!(response(get("papers/2"), 200).await["kind"], kept);
        response(post(&format!("undo/{}", changed["undo"].as_str().unwrap())), 204).await;
    }
    let original = get("papers/1/original").send().await.unwrap();
    assert_eq!(original.headers()["content-type"], "application/pdf");
    let disposition = original.headers()["content-disposition"].to_str().unwrap();
    assert!(disposition.starts_with("attachment; filename=\"___.pdf\"; filename*=UTF-8''%"));
    assert_eq!(
        original.bytes().await.unwrap().as_ref(),
        include_bytes!("../../tests/papers/manual.pdf")
    );
    for (size, bytes) in [
        ("thumb", "small"),
        ("full", "large"),
        ("full&original=true", "original"),
    ] {
        let picture = get(&format!("papers/1/pages/2?size={size}")).send().await.unwrap();
        assert_eq!(picture.headers()["content-type"], "image/jpeg");
        assert_eq!(picture.text().await.unwrap(), bytes);
    }
    for (version, bytes) in [("2", "original"), ("3", "large"), ("5", "new scan"), ("4", "large")] {
        sqlx::query("UPDATE readings SET reader='pp-ocrv6-small',version=$1 WHERE paper_id=1")
            .bind(version)
            .execute(&pool)
            .await
            .unwrap();
        let picture = get("papers/1/pages/2?size=full").send().await.unwrap();
        assert_eq!(
            picture.text().await.unwrap(),
            bytes,
            "the places of this reading are on that picture"
        );
    }
    response(get("papers/1/pages/0?size=full"), 404).await;
    response(get("papers/1/pages/1/original"), 404).await;
    response(get("papers/1/pages/1?size=tiny"), 400).await;
    response(get("uploads/absent"), 404).await;
    response(post("uploads").multipart(Form::new().text("file", "abc")), 400).await;
    response(
        post("uploads").multipart(Form::new().part("file", Part::text("abc").file_name("a"))),
        415,
    )
    .await;
    let pdf = |name: &str| {
        Part::bytes(include_bytes!("../../tests/papers/manual.pdf").to_vec())
            .file_name(name.to_owned())
            .mime_str("application/pdf")
            .unwrap()
    };
    let photo = || {
        Part::bytes(include_bytes!("../../tests/papers/vet-bill.jpg").to_vec())
            .file_name("page.jpg")
            .mime_str("image/jpeg")
            .unwrap()
    };
    let mut uploads = vec![];
    for bad in [false, true] {
        let mut form = Form::new()
            .part("file", photo())
            .part("file", photo())
            .part("file", pdf("keep.pdf"));
        if bad {
            // Whoever sent it still has all of it, so a store that is off costs nothing.
            let bad = Part::text("%PDF-bad").file_name("bad.pdf");
            let jobs = || sqlx::query_scalar::<_, i64>("SELECT count(*) FROM uploads").fetch_one(&pool);
            let before = jobs().await.unwrap();
            response(post("uploads").multipart(form.part("file", bad)), 503).await;
            assert_eq!(jobs().await.unwrap(), before);
            form = Form::new()
                .part("file", photo())
                .part("file", photo())
                .part("file", pdf("keep.pdf"));
        }
        let waiting = response(post("uploads").multipart(form), 202).await;
        let path = format!("uploads/{}", waiting["job"].as_str().unwrap());
        if bad {
            sqlx::query(
                "WITH p AS (INSERT INTO papers(sha256) VALUES('locked') RETURNING id),
                 j AS (INSERT INTO jobs(kind,key,tries,given_up,error) SELECT 'paper',id::text,5,true,'locked' FROM p),
                 h AS (INSERT INTO home_papers(home,paper_id,name,media_type) SELECT 'test',id,'bad.pdf','application/pdf' FROM p RETURNING id)
                 INSERT INTO upload_parts SELECT $1,2,id FROM h",
            )
            .bind(waiting["job"].as_str())
            .execute(&pool)
            .await
            .unwrap();
        }
        let done = response(get(&path), 200).await;
        assert_eq!(done["state"], if bad { "failed" } else { "done" });
        assert_eq!(done["papers"][0]["id"], "2");
        assert_eq!(done["papers"][1]["id"], "1");
        assert_eq!(done["error"].is_string(), bad);
        uploads.push(done);
    }
    let with_starts = |starts: &str| {
        post("uploads").multipart(
            Form::new()
                .part("file", photo())
                .part("file", photo())
                .text("starts", starts.to_owned()),
        )
    };
    for starts in ["[1]", "[3]", "[2,2]", "[0]", "bad"] {
        response(with_starts(starts), 400).await;
    }
    assert_eq!(
        response(with_starts("[2]"), 202).await["papers"]
            .as_array()
            .unwrap()
            .len(),
        2
    );
    let submitted = files.0.lock().unwrap();
    assert!(submitted[0].starts_with(b"%PDF"));
    assert_eq!(submitted[1].as_ref(), include_bytes!("../../tests/papers/manual.pdf"));
    contract(
        "answers.ts",
        &[
            ("Catalog", &catalog),
            ("Paper", &paper),
            ("Paper", &edited),
            ("Results", &results),
            ("Results", &almost),
            ("Upload", &uploads[0]),
            ("Upload", &uploads[1]),
            ("Change", &change),
            ("Change", &skip),
            ("Changed", &changed),
            ("Seen", &seen),
            ("Failure", &failure),
        ],
    );
}

#[tokio::test]
async fn grouped_photos_keep_their_bytes_and_follow_their_pages() {
    let pool = database("photographs").await;
    let folder = tempfile::tempdir().unwrap();
    let store = Arc::new(crate::files::Folder(folder.path().into()));
    let home = Home {
        name: "test".into(),
        pool: pool.clone(),
        zone: "UTC".into(),
        local: true,
        tagger: None,
        inventory: None,
        files: store.clone(),
    };
    let api = serve(home, true).await;
    let client = Client::new();
    let get = |path: &str| client.get(format!("{api}/papers/{path}"));
    let encode = |format| {
        let mut bytes = std::io::Cursor::new(vec![]);
        image::RgbaImage::from_pixel(10, 20, image::Rgba([1, 3, 5, 70]))
            .write_to(&mut bytes, format)
            .unwrap();
        bytes.into_inner()
    };
    let png = encode(image::ImageFormat::Png);
    let webp = encode(image::ImageFormat::WebP);
    let jpg = include_bytes!("../../tests/papers/vet-bill.jpg");
    let pdf = photos::from_pictures(&[jpg, &webp]).unwrap();
    seed(&pool, &crate::files::sha256(&pdf), &[page(1, "A"), page(2, "B")], &[]).await;
    seed(&pool, &crate::files::sha256(jpg), &[page(1, "C")], &[]).await;
    sqlx::query("UPDATE home_papers SET name='single.jpg', media_type='image/jpeg' WHERE id=2")
        .execute(&pool)
        .await
        .unwrap();
    for _ in 0..2 {
        let form = Form::new()
            .part("file", Part::bytes(jpg.as_slice()).file_name("front.jpg"))
            .part("original", Part::bytes(png.clone()).file_name("front.png"))
            .part("file", Part::bytes(webp.clone()).file_name("back.webp"))
            .part("file", Part::bytes(jpg.as_slice()).file_name("single.jpg"))
            .text("starts", "[3]");
        let job = response(client.post(format!("{api}/uploads")).multipart(form), 202).await;
        assert_eq!(job["papers"][0]["id"], "1");
        assert_eq!(job["papers"][1]["id"], "2");
    }
    assert_eq!(get("1/original").send().await.unwrap().bytes().await.unwrap(), pdf);
    let group = response(get("1"), 200).await;
    assert_eq!(group["photos"], json!([1, 2]));
    assert_eq!(response(get("2"), 200).await["photos"], json!([1]));
    for (path, name, media, bytes) in [
        ("1/pages/1/original", "front.png", "image/png", png.as_slice()),
        ("1/pages/2/original", "back.webp", "image/webp", webp.as_slice()),
        ("2/pages/1/original", "single.jpg", "image/jpeg", jpg.as_slice()),
    ] {
        let file = get(path).send().await.unwrap();
        assert_eq!(file.headers()["cache-control"], "private, no-store");
        assert_eq!(file.headers()["content-type"], media);
        assert!(file.headers()["content-disposition"].to_str().unwrap().contains(name));
        assert_eq!(file.bytes().await.unwrap(), bytes);
    }
    response(get("1/pages/3/original"), 404).await;
    let split = json!({"action":"split","paper":{"id":"1","revision":group["revision"]},"starts":[2],"keep":1});
    let parts = response(client.post(format!("{api}/arrange")).json(&split), 200).await;
    let back = parts["papers"][1]["id"].as_str().unwrap();
    assert_eq!(response(get(back), 200).await["photos"], json!([1]));
    let file = get(&format!("{back}/pages/1/original")).send().await.unwrap();
    assert_eq!(file.bytes().await.unwrap(), webp);
    response(get("1/pages/2/original"), 404).await;
}

#[tokio::test]
async fn redaction_uses_the_visible_source_page() {
    let pool = database("redaction_pages").await;
    let back = page(2, "Café 電力");
    seed(&pool, "one", &[page(1, "Front"), back.clone()], &[]).await;
    sqlx::query(
        "INSERT INTO photo_files(filing_id,number,sha256,name,media_type) VALUES(1,2,'camera','back.png','image/png')",
    )
    .execute(&pool)
    .await
    .unwrap();
    let h = hands(&pool).await;
    let paper = h.revision(&json!("1")).await;
    let split = h
        .arrange(json!({"action":"split","paper":paper,"starts":[2],"keep":1}))
        .await;
    let id = split["papers"][1]["id"].as_str().unwrap();
    let path = format!("papers/{id}/pages/1/layout");
    let scan = h.get(&format!("{path}?size=thumb")).await;
    assert_eq!(scan["image"], "c21hbGw=");
    assert_eq!(
        serde_json::from_value::<Vec<Line>>(scan["lines"].clone()).unwrap(),
        back.lines
    );
    let text = h.get(&format!("{path}?size=full&image=false")).await;
    assert_eq!(text["lines"].as_array().unwrap().len(), back.lines.len());
    assert_eq!(text["lines"][0]["text"], scan["lines"][0]["text"]);
    assert!(text.get("image").is_none());
    let original = h.get(&format!("{path}?size=full&original=true")).await;
    assert_eq!(original["image"], "camera:1:false:true:1");
    assert_eq!(
        serde_json::from_value::<Vec<Line>>(original["lines"].clone()).unwrap(),
        page(1, "      Uncropped").lines
    );
    let get = |path: &str| h.client.get(format!("{}/{path}", h.api));
    response(get("papers/1/pages/2/layout?size=full"), 404).await;
    response(get(&format!("{path}?size=full&image=false&original=true")), 400).await;
    let mut outside = back.lines[0].clone();
    outside.text = "Printed beside the page".into();
    outside.quad = [[1.0, 0.4], [1.0, 0.4], [1.0, 0.5], [1.0, 0.5]];
    outside.edges = (0..=23).map(|i| i as f32 / 23.0).collect();
    sqlx::query("UPDATE pages SET layout=jsonb_insert(layout,'{lines,0}',$1) WHERE number=2")
        .bind(DbJson(&outside))
        .execute(&pool)
        .await
        .unwrap();
    assert_eq!(h.get(&format!("{path}?size=thumb")).await, scan);
    assert_eq!(h.get(&format!("{path}?size=full&image=false")).await, text);
    let pages = format!("papers/{id}/pages");
    let ratio = json!(612. / 792.);
    assert_eq!(h.get(&pages).await, json!([{"ratio": ratio}]));
    let lines: Vec<_> = back.lines.iter().map(|line| &line.text).collect();
    let whole = h.get(&format!("{pages}?text=true")).await;
    assert_eq!(whole, json!([{"ratio": ratio, "lines": lines}]));
    sqlx::query("INSERT INTO reread_text(filing_id,number,text) VALUES($1,1,'Cafe 12.00')")
        .bind(id.parse::<i64>().unwrap())
        .execute(&pool)
        .await
        .unwrap();
    for (query, is_there) in [
        ("size=full&image=false", true),
        ("size=full", true),
        ("size=full&original=true", false),
    ] {
        let sonnet = h.get(&format!("{path}?{query}")).await.get("sonnet").cloned();
        assert_eq!(sonnet, is_there.then(|| json!("Cafe 12.00")), "{query}");
    }
    let searched = h.get(&format!("{pages}?text=true")).await;
    assert_eq!(
        searched,
        json!([{"ratio": ratio, "lines": lines, "sonnet": "Cafe 12.00"}])
    );
    assert_eq!(h.get(&pages).await, json!([{"ratio": ratio}]));
    let front = split["papers"][0]["id"].as_str().unwrap();
    let front = h
        .get(&format!("papers/{front}/pages/1/layout?size=full&image=false"))
        .await;
    assert!(front.get("sonnet").is_none());
    sqlx::query("DELETE FROM reread_text").execute(&pool).await.unwrap();
    let name = |answer: &Value| (answer["lines"][0]["text"].clone(), answer["lines"][0]["quad"].clone());
    for change in [
        "UPDATE pages SET layout=jsonb_set(layout,'{source}','\"picture\"') WHERE number=2",
        "UPDATE pages SET layout=jsonb_set(layout #- '{lines,0}','{lines,0,edges}','[0,1]') WHERE number=2",
    ] {
        sqlx::query(change).execute(&pool).await.unwrap();
        let shown = h.get(&format!("{path}?size=thumb")).await;
        assert_eq!(name(&shown), name(&scan));
        assert_eq!(shown["lines"][0]["edges"].as_array().unwrap().len(), 8);
        assert_eq!(h.get(&format!("{pages}?text=true")).await, whole);
    }
}

#[tokio::test]
async fn a_page_without_text_or_reading_comes_with_its_picture() {
    let pool = database("no_text").await;
    seed(&pool, "one", &[page(1, "Front"), page(2, "")], &[]).await;
    let h = hands(&pool).await;
    let path = "papers/1/pages/2/layout";
    let pictures = [("thumb", "c21hbGw="), ("full", "bGFyZ2U=")];
    for (size, image) in pictures {
        let shown = h.get(&format!("{path}?size={size}")).await;
        assert_eq!(shown, json!({"image": image, "lines": []}));
    }
    sqlx::query("DELETE FROM pages WHERE number=2")
        .execute(&pool)
        .await
        .unwrap();
    for (size, image) in pictures {
        assert_eq!(h.get(&format!("{path}?size={size}")).await, json!({"image": image}));
    }
    let text = h.client.get(format!("{}/{path}?size=full&image=false", h.api));
    response(text, 503).await;
}

#[tokio::test]
async fn arrangements_follow_pages_and_undo_as_one_decision() {
    let pool = database("arrange").await;
    let home = Home {
        name: "test".into(),
        pool: pool.clone(),
        zone: "America/Los_Angeles".into(),
        local: true,
        tagger: None,
        inventory: None,
        files: Arc::new(Local::default()),
    };
    let today = home.today().await.unwrap();
    let api = serve(home, true).await;
    let client = Client::new();
    let get = |path: &str| client.get(format!("{api}/{path}"));
    let post = |path: &str| client.post(format!("{api}/{path}"));
    let arrange = |body: &Value| post("arrange").json(body);
    let undo = |event: &Value| post(&format!("undo/{}", event["undo"].as_str().unwrap()));
    let revision = |p: &Value| json!({"id":p["id"],"revision":p["revision"]});
    let guess: crate::wire::Guess = serde_json::from_value(json!({
        "field":"date","state":"missing","value":null,"place":null,"sure":0.1
    }))
    .unwrap();
    seed(
        &pool,
        "one",
        &[page(1, "First"), page(2, "Second"), page(3, "Crystal")],
        &[guess],
    )
    .await;
    seed(&pool, "two", &[page(1, "Quartz")], &[]).await;
    let correct = |id: &str, p: &Value, key: &str, value: &str, place: Value| {
        post(&format!("papers/{id}/changes")).json(&json!({
            "revision":p["revision"],"action":"correct","key":key,"value":value,"place":place
        }))
    };
    let first = response(get("papers/1"), 200).await;
    response(correct("1", &first, "title", "First title", Value::Null), 200).await;
    let titled = response(get("papers/1"), 200).await;
    response(
        correct(
            "1",
            &titled,
            "sender",
            "Writer",
            json!({"page":3,"box":[0.2,0.1,0.4,0.05]}),
        ),
        200,
    )
    .await;
    let one = response(get("papers/1"), 200).await;
    let second = response(get("papers/2"), 200).await;
    response(correct("2", &second, "title", "Other title", Value::Null), 200).await;
    let two = response(get("papers/2"), 200).await;
    let before = response(get("catalog"), 200).await;
    let split = json!({"action":"split","paper":revision(&one),"starts":[2],"keep":1});
    for starts in [json!([]), json!([1]), json!([3, 2]), json!([4])] {
        let mut invalid = split.clone();
        invalid["starts"] = starts;
        response(arrange(&invalid), 400).await;
    }
    assert_eq!(response(get("papers/1"), 200).await, one);
    let parts = response(arrange(&split), 200).await;
    response(arrange(&split), 409).await;
    assert_eq!(parts["papers"][0]["pages"], 1);
    assert_eq!(parts["papers"][0]["title"], "First title");
    assert_eq!(parts["papers"][1]["pages"], 2);
    assert_eq!(parts["papers"][1]["sender"], "Writer");
    response(get("papers/1"), 404).await;
    response(get("papers/1/pages/1?size=full"), 404).await;
    assert_eq!(get("papers/1/original").send().await.unwrap().status(), 200);
    assert_eq!(response(get("deleted"), 200).await, json!([]));
    let last = parts["papers"][1]["id"].as_str().unwrap();
    let derived = response(get(&format!("papers/{last}")), 200).await;
    assert_eq!(derived["fields"]["sender"]["place"]["page"], 2);
    assert_eq!(derived["sources"][0]["id"], "1");
    let hit = response(question(&api, "crystal"), 200).await;
    assert_eq!(hit["found"][0]["id"], last);
    assert_eq!(hit["found"][0]["passages"][0]["page"], 2);
    response(undo(&parts), 204).await;
    response(undo(&parts), 204).await;
    assert_eq!(response(get("catalog"), 200).await["queue"], before["queue"]);
    let restored = response(get("papers/1"), 200).await;
    assert_eq!(restored["fields"], one["fields"]);
    let temporary = response(arrange(&json!({"action":"delete","paper":revision(&restored)})), 200).await;
    response(undo(&temporary), 204).await;
    let restored = response(get("papers/1"), 200).await;
    assert_eq!(restored["fields"], one["fields"]);
    let join = json!({"action":"join","papers":[revision(&restored),revision(&two)],
        "order":[{"id":"2","page":1},{"id":"1","page":3},{"id":"1","page":1},{"id":"1","page":2}]});
    let mut duplicate = join.clone();
    duplicate["order"][3]["page"] = json!(1);
    response(arrange(&duplicate), 400).await;
    let joined = response(arrange(&join), 200).await;
    let id = joined["papers"][0]["id"].as_str().unwrap();
    let detail = response(get(&format!("papers/{id}")), 200).await;
    assert_eq!(detail["title"], "First title");
    assert_eq!(detail["fields"]["sender"]["place"]["page"], 2);
    assert_eq!(detail["sources"][0]["id"], "2");
    assert_eq!(detail["sources"][1]["id"], "1");
    response(correct(id, &detail, "title", "Joint record", Value::Null), 200).await;
    response(undo(&joined), 409).await;
    let edited = response(get(&format!("papers/{id}")), 200).await;
    let delete = json!({"action":"delete","paper":revision(&edited)});
    let removed = response(arrange(&delete), 200).await;
    assert_eq!(removed["papers"], json!([]));
    let deleted = response(get("deleted"), 200).await;
    assert_eq!(deleted[0]["title"], "Joint record");
    assert_eq!(deleted[0]["expires"], json!(today + chrono::Duration::days(30)));
    assert_eq!(response(get("catalog"), 200).await["papers"], json!([]));
    assert_eq!(response(question(&api, "crystal"), 200).await["found"], json!([]));
    response(get("papers/1/original"), 404).await;
    let restore = json!({"action":"restore","paper":revision(&deleted[0])});
    let back = response(arrange(&restore), 200).await;
    assert_eq!(back["papers"][0]["id"], id);
    response(undo(&removed), 409).await;
    response(undo(&back), 204).await;
    let expired = response(get("deleted"), 200).await;
    sqlx::query(
        "UPDATE home_papers SET deleted_on=deleted_on-31,deleted_at=now()-interval '31 days' WHERE state='deleted'",
    )
    .execute(&pool)
    .await
    .unwrap();
    assert_eq!(response(get("deleted"), 200).await[0]["id"], expired[0]["id"]);
    let mut tx = pool.begin().await.unwrap();
    crate::retention::retire(&mut tx).await.unwrap();
    tx.commit().await.unwrap();
    assert_eq!(response(get("deleted"), 200).await, json!([]));
    response(arrange(&json!({"action":"restore","paper":revision(&expired[0])})), 404).await;
    seed(&pool, "three", &[page(1, "Late")], &[]).await;
    let third = response(get("papers/3"), 404).await;
    assert!(third["error"].is_string());
    let late = response(get("catalog"), 200).await;
    let late_id = late["papers"][0]["id"].as_str().unwrap();
    let late = response(get(&format!("papers/{late_id}")), 200).await;
    let deletion = response(arrange(&json!({"action":"delete","paper":revision(&late)})), 200).await;
    sqlx::query("UPDATE home_papers SET deleted_on=deleted_on-30 WHERE state='deleted'")
        .execute(&pool)
        .await
        .unwrap();
    response(undo(&deletion), 409).await;
    assert_eq!(response(get("catalog"), 200).await["papers"], json!([]));
    let contract_samples = [
        ("Paper", &detail),
        ("Arrange", &split),
        ("Arrange", &join),
        ("Arrange", &delete),
        ("Arrange", &restore),
        ("Arranged", &parts),
        ("Arranged", &removed),
        ("Deleted[]", &deleted),
    ];
    contract("arrangements.ts", &contract_samples);
}

#[tokio::test]
async fn homes_share_only_the_file_and_its_reading() {
    let pool = database("homes").await;
    let home = Home {
        name: "test".into(),
        pool: pool.clone(),
        zone: "UTC".into(),
        local: true,
        tagger: None,
        inventory: None,
        files: Arc::new(Local::default()),
    };
    seed(&pool, "one", &[page(1, "Visible in both homes")], &[]).await;
    sqlx::query(
        "INSERT INTO home_papers(home,paper_id,name,media_type) VALUES('other',1,'other.pdf','application/pdf')",
    )
    .execute(&pool)
    .await
    .unwrap();
    let a = serve(home.clone(), true).await;
    let b = serve(
        Home {
            name: "other".into(),
            ..home
        },
        true,
    )
    .await;
    let client = Client::new();
    let get = |url: &str, path: &str| client.get(format!("{url}/{path}"));
    let before = response(get(&a, "papers/1"), 200).await;
    let second = response(get(&b, "papers/2"), 200).await;
    let change = json!({"action":"correct","key":"title","value":"Private","place":null,"revision":before["revision"]});
    let changed = response(client.post(format!("{a}/papers/1/changes")).json(&change), 200).await;
    for route in ["papers/1", "papers/1/pages/1?size=thumb", "papers/1/original"] {
        response(get(&b, route), 404).await;
    }
    response(client.post(format!("{b}/papers/1/changes")).json(&change), 404).await;
    response(
        client.post(format!("{b}/undo/{}", changed["undo"].as_str().unwrap())),
        404,
    )
    .await;
    assert_eq!(response(get(&b, "papers/2"), 200).await, second);
    assert_eq!(
        response(get(&b, "catalog"), 200).await["papers"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
    assert_eq!(response(question(&b, "private"), 200).await["found"], json!([]));
    assert_eq!(response(question(&a, "private"), 200).await["found"][0]["id"], "1");
    let job: String = sqlx::query_scalar("INSERT INTO uploads(home) VALUES('test') RETURNING job")
        .fetch_one(&pool)
        .await
        .unwrap();
    sqlx::query("INSERT INTO upload_parts(job,position,filing_id) VALUES($1,0,1)")
        .bind(&job)
        .execute(&pool)
        .await
        .unwrap();
    response(get(&b, &format!("uploads/{job}")), 404).await;
}

#[tokio::test]
async fn corrections_search_and_rates_keep_the_printed_period() {
    let pool = database("periods").await;
    let home = hands(&pool).await;
    for (i, date) in ["2023", "2023-04", "2023-04-01"].into_iter().enumerate() {
        let id = seed(&pool, &i.to_string(), &[page(1, "Letter")], &[]).await;
        let path = format!("papers/{id}");
        let revision = home.get(&path).await["revision"].clone();
        let change = json!({"action":"correct","key":"date","value":date,"place":null,"revision":revision});
        response(
            home.client.post(format!("{}/{path}/changes", home.api)).json(&change),
            200,
        )
        .await;
        assert_eq!(home.get(&path).await["date"], date);
    }
    for (q, want) in [
        ("april 2023", vec!["3", "2"]),
        ("2023", vec!["3", "2", "1"]),
        ("january 2023", vec![]),
    ] {
        let hits = response(question(&home.api, q), 200).await;
        let ids: Vec<_> = hits["found"]
            .as_array()
            .unwrap()
            .iter()
            .map(|h| h["id"].as_str().unwrap())
            .collect();
        assert_eq!(ids, want, "{q}");
    }
    sqlx::query("INSERT INTO rates(currency,day,rate) VALUES('EUR','2023-04-28',1.1),('EUR','2023-05-01',1.2)")
        .execute(&pool)
        .await
        .unwrap();
    let mut cards = [json!({"id":"2","date":"2023-04","amount":"EUR10.00"})];
    rates::estimate(
        &mut pool.acquire().await.unwrap(),
        &mut cards,
        "2023-05-02".parse().unwrap(),
    )
    .await
    .unwrap();
    assert_eq!(cards[0]["estimate"]["day"], "2023-04-28");
    assert_eq!(cards[0]["date"], "2023-04");
}

#[tokio::test]
async fn a_paper_without_a_date_is_placed_by_the_day_it_was_uploaded() {
    let pool = database("added").await;
    let home = Home {
        zone: "America/Los_Angeles".into(),
        ..home_of(&pool, "test")
    };
    let hands = Hands {
        api: serve(home, true).await,
        client: Client::new(),
    };
    let dated = |date: &str| {
        let guess = json!([{"field":"date","state":"found","value":date,"sure":1.0}]);
        serde_json::from_value::<Vec<crate::wire::Guess>>(guess).unwrap()
    };
    seed(&pool, "bill", &[page(1, "Letter")], &dated("2023-04-20")).await;
    seed(&pool, "photo", &[page(1, "Letter"), page(2, "Letter")], &[]).await;
    seed(&pool, "month", &[page(1, "Letter")], &dated("2023-04")).await;
    // A file that could not be read is among the papers too.
    sqlx::raw_sql(
        "WITH p AS (INSERT INTO papers(sha256) VALUES('locked') RETURNING id),
         j AS (INSERT INTO jobs(kind,key,tries,given_up,error) SELECT 'paper',id::text,5,true,'locked' FROM p)
         INSERT INTO home_papers(home,paper_id,name,media_type) SELECT 'test',id,'locked.pdf','application/pdf' FROM p",
    )
    .execute(&pool)
    .await
    .unwrap();
    // In Los Angeles it is still the evening of April 25.
    sqlx::raw_sql("UPDATE papers SET arrived_at='2023-04-26 04:00Z'")
        .execute(&pool)
        .await
        .unwrap();
    let ids = |hits: &Value| -> Vec<String> {
        let hits = hits.as_array().unwrap().iter();
        hits.map(|hit| hit["id"].as_str().unwrap().to_owned()).collect()
    };

    let catalog = hands.get("catalog").await;
    let card = |id: &str| {
        let mut cards = catalog["papers"].as_array().unwrap().iter();
        cards.find(|card| card["id"] == id).unwrap().clone()
    };
    assert_eq!(
        (&card("2")["date"], &card("2")["added"]),
        (&Value::Null, &json!("2023-04-25"))
    );
    assert!(card("1").get("added").is_none() && card("3").get("added").is_none());
    assert_eq!((&card("2")["unsure"], &catalog["queue"]), (&json!([]), &json!([])));
    assert!(hands.get("papers/2").await["fields"].get("date").is_none());

    let april = response(question(&hands.api, "april 2023"), 200).await;
    assert_eq!(ids(&april["found"]), ["4", "2", "1", "3"]);
    assert_eq!(card("4")["added"], "2023-04-25");
    let march = response(question(&hands.api, "letter march 2023"), 200).await;
    assert_eq!(march["found"], json!([]));
    let almost = march["almost"].as_array().unwrap();
    let off = |id: &str| almost.iter().find(|hit| hit["id"] == id).unwrap()["off"].clone();
    assert_eq!(
        (off("2"), off("3")),
        (json!("Added April 25, 2023"), json!("Dated April 2023"))
    );

    let mut tx = pool.begin().await.unwrap();
    reading(&mut tx, 2, &[page(1, "Letter again"), page(2, "Letter")], &[]).await;
    tx.commit().await.unwrap();
    assert_eq!(hands.get("papers/2").await["added"], "2023-04-25");
    let split = json!({"action":"split","paper":hands.revision(&json!("2")).await,"starts":[2],"keep":1});
    let parts = hands.arrange(split).await;
    for part in parts["papers"].as_array().unwrap() {
        assert_eq!((&part["date"], &part["added"]), (&Value::Null, &json!("2023-04-25")));
    }
    let id = parts["papers"][0]["id"].as_str().unwrap();
    let change = json!({"action":"correct","key":"date","value":"2021-02","place":null,"revision":hands.revision(&json!(id)).await["revision"]});
    response(
        hands
            .client
            .post(format!("{}/papers/{id}/changes", hands.api))
            .json(&change),
        200,
    )
    .await;
    let paper = hands.get(&format!("papers/{id}")).await;
    assert_eq!((&paper["date"], paper.get("added")), (&json!("2021-02"), None));
    let found = response(question(&hands.api, "february 2021"), 200).await;
    assert_eq!(ids(&found["found"]), [id]);
}

#[tokio::test]
async fn rates_follow_the_due_day_but_not_a_later_publication() {
    let pool = database("rates").await;
    seed(&pool, "bill", &[page(1, "Invoice")], &[]).await;
    let xml = r#"<Envelope><Cube><Cube time="2026-01-02"><Cube currency="USD" rate="1.25"/><Cube currency="JPY" rate="150"/></Cube><Cube time="2026-01-05"><Cube currency="USD" rate="1.50"/><Cube currency="JPY" rate="150"/></Cube></Cube></Envelope>"#;
    rates::import(&pool, xml).await.unwrap();
    let mut db = pool.acquire().await.unwrap();
    let mut cards = [json!({"id":"1","date":"2026-01-03","due":"2026-01-06","amount":"JPY150"})];
    rates::estimate(&mut db, &mut cards, "2026-01-06".parse().unwrap())
        .await
        .unwrap();
    assert_eq!(cards[0]["estimate"]["usd"], 1.50);
    rates::estimate(&mut db, &mut cards, "2026-01-07".parse().unwrap())
        .await
        .unwrap();
    assert_eq!(cards[0]["estimate"]["usd"], 1.25);
    let mut unknown = [
        json!({"id":"1","date":"2025-01-03","amount":"JPY150"}),
        json!({"id":"1","date":"2026-01-03","amount":"XXX10.00"}),
    ];
    rates::estimate(&mut db, &mut unknown, "2026-01-06".parse().unwrap())
        .await
        .unwrap();
    assert!(unknown.iter().all(|c| c.get("estimate").is_none()));
}

#[tokio::test]
async fn an_upload_ends_when_there_is_a_title_or_a_file_that_cannot_be_read() {
    let pool = database("ends").await;
    let folder = env::temp_dir().join(format!("papers-ends-{}", std::process::id()));
    let home = Home {
        name: "test".into(),
        pool: pool.clone(),
        zone: "UTC".into(),
        local: true,
        tagger: None,
        inventory: None,
        files: Arc::new(crate::files::Folder(folder.clone())),
    };
    let api = serve(home, true).await;
    let client = Client::new();
    let send = |file: &[u8], name: &str| {
        let part = Part::bytes(file.to_vec()).file_name(name.to_owned());
        client
            .post(format!("{api}/uploads"))
            .multipart(Form::new().part("file", part))
    };
    let state = async |upload: &Value| {
        let path = format!("{api}/uploads/{}", upload["job"].as_str().unwrap());
        response(client.get(path), 200).await
    };
    // Line breaks before a PDF are common, and not every phone says what kind of file it sends.
    let letter = [b"\r\n", include_bytes!("../../tests/papers/rent-letter.pdf").as_slice()].concat();
    response(send(&letter, "letter.pdf"), 503).await;
    fs::create_dir(&folder).unwrap();
    let upload = response(send(&letter, "letter.pdf"), 202).await;
    assert_eq!(state(&upload).await["state"], "waiting");
    let reading: i64 = sqlx::query_scalar(
        "WITH r AS (INSERT INTO readings(paper_id,reader,version,total,started_at,finished_at) VALUES(1,'test','1',1,now(),now()) RETURNING id)
         INSERT INTO pages(reading_id,number,text,layout) SELECT id,1,'Rent','{}' FROM r RETURNING reading_id",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(state(&upload).await["state"], "reading");
    sqlx::query("UPDATE jobs SET error='the tagger is off'")
        .execute(&pool)
        .await
        .unwrap();
    assert_eq!(state(&upload).await["state"], "done");
    sqlx::query("UPDATE jobs SET error=NULL").execute(&pool).await.unwrap();
    sqlx::query("INSERT INTO taggings(reading_id,tagger,version,made_at) VALUES($1,'test','1',now())")
        .bind(reading)
        .execute(&pool)
        .await
        .unwrap();
    assert_eq!(state(&upload).await["state"], "done");
    assert!(state(&upload).await["papers"][0].get("alreadyHere").is_none());
    let locked = response(send(b"%PDF-1.7 locked", "locked.pdf"), 202).await;
    let last_try = |tries: i32, error: &'static str| {
        sqlx::query("UPDATE jobs SET tries=$1, error=$2 WHERE key='2'")
            .bind(tries)
            .bind(error)
            .execute(&pool)
    };
    last_try(0, "the reader is off").await.unwrap();
    assert_eq!(state(&locked).await["state"], "waiting");
    last_try(2, "PasswordError").await.unwrap();
    let failed = state(&locked).await;
    assert_eq!(failed["state"], "failed");
    assert_eq!(failed["error"], "Could not read locked.pdf");
    let repeated = response(send(&letter, "renamed.pdf"), 202).await;
    assert_eq!(repeated["papers"][0]["id"], "1");
    assert_eq!(repeated["papers"][0]["alreadyHere"], true);
    assert_eq!(state(&repeated).await["papers"][0]["alreadyHere"], true);
    fs::remove_dir_all(folder).unwrap();
}

#[tokio::test]
async fn words_are_found_in_every_language_also_with_the_locale_c() {
    // What CloudNativePG gives a new database when nothing else is said.
    let url = env::var("TEST_DATABASE_URL").unwrap();
    let server = PgPool::connect(&url).await.unwrap();
    let name = format!("screens_locale_{}", std::process::id());
    let run = async |sql: String| sqlx::query(sqlx::AssertSqlSafe(sql)).execute(&server).await.unwrap();
    run(format!(
        "CREATE DATABASE {name} TEMPLATE template0 ENCODING 'UTF8' LOCALE 'C'"
    ))
    .await;
    let options = url.parse::<sqlx::postgres::PgConnectOptions>().unwrap().database(&name);
    let pool = PgPool::connect_with(options).await.unwrap();
    sqlx::migrate!().run(&pool).await.unwrap();
    job_queue::Queue::open(pool.clone()).await.unwrap();
    let text = "Hausrat MÜLLER, Größe 5\nNTT東日本 請求書\n電気料金\nThe lease of our café";
    seed(&pool, "one", &[page(1, text)], &[]).await;
    sqlx::query("UPDATE home_papers SET description='**配達予定**'")
        .execute(&pool)
        .await
        .unwrap();
    let today = "2026-12-28".parse().unwrap();
    for (q, words) in [
        ("müller", vec!["müller"]),
        ("GRÖSSE größe", vec!["größe"]),
        ("NTT東日本", vec!["ntt東日本"]),
        ("配達予定", vec!["配達予定"]),
        ("電気料金の請求書", vec!["電気料金", "請求書"]),
        ("our lease", vec!["lease"]),
        ("a café of yours", vec!["café"]),
    ] {
        let results = search::find(&home_of(&pool, "test"), q, today).await.unwrap();
        let hits = [&results["found"], &results["almost"]].map(|hits| hits.as_array().unwrap().len());
        assert_eq!(hits.iter().sum::<usize>(), 1, "{q}: {results}");
        for word in words {
            assert!(
                results["words"].as_array().unwrap().iter().any(|w| w == word),
                "{q}: {results}"
            );
        }
    }
    let results = search::find(&home_of(&pool, "test"), "our lease", today).await.unwrap();
    assert_eq!(results["found"][0]["id"], "1");
    for (paper, date) in [("two", "2025-03-01"), ("three", "2025-02-01")] {
        let guess = json!([{"field":"date","state":"found","value":date,"sure":1}]);
        seed(
            &pool,
            paper,
            &[page(1, "Letter")],
            &serde_json::from_value::<Vec<_>>(guess).unwrap(),
        )
        .await;
    }
    let results = search::find(&home_of(&pool, "test"), "2025", today).await.unwrap();
    let order: Vec<_> = results["found"]
        .as_array()
        .unwrap()
        .iter()
        .map(|hit| &hit["id"])
        .collect();
    assert_eq!(order, ["2", "3"]);
    pool.close().await;
    run(format!("DROP DATABASE {name}")).await;
}

#[tokio::test]
async fn a_paper_that_is_read_again_keeps_its_title_until_the_new_reading_has_one() {
    let pool = database("again").await;
    let home = Home {
        name: "test".into(),
        pool: pool.clone(),
        zone: "UTC".into(),
        local: true,
        tagger: None,
        inventory: None,
        files: Arc::new(Local::default()),
    };
    let guesses: Vec<crate::wire::Guess> = serde_json::from_value(json!([
        {"field":"title","state":"found","value":"Lease","sure":0.9},{"field":"date","state":"found","value":"2025-03-01","sure":0.9}
    ]))
    .unwrap();
    let pages = [page(1, "Lease"), page(2, "Rooms"), page(3, "Empty")];
    seed(&pool, "one", &pages, &guesses).await;
    sqlx::raw_sql("UPDATE readings SET finished_at=now()")
        .execute(&pool)
        .await
        .unwrap();
    let shown = async || {
        let card = catalog::cards(&home, &[1], false).await.unwrap().pop().unwrap();
        json!([card["title"], card["date"], card["ready"], card["pages"]])
    };
    assert_eq!(shown().await, json!(["Lease", "2025-03-01", 3, 3]));
    // The new reader finds that the last page is none.
    sqlx::raw_sql(
        "INSERT INTO readings(paper_id,reader,version,total,started_at) VALUES(1,'test','2',2,clock_timestamp());
         INSERT INTO pages(reading_id,number,text,layout) VALUES(2,1,'Lease','{}')",
    )
    .execute(&pool)
    .await
    .unwrap();
    assert_eq!(shown().await, json!(["Lease", "2025-03-01", 3, 3]));
    sqlx::raw_sql(
        "INSERT INTO pages(reading_id,number,text,layout) VALUES(2,2,'Rooms','{}');
         UPDATE readings SET finished_at=now() WHERE id=2",
    )
    .execute(&pool)
    .await
    .unwrap();
    assert_eq!(shown().await, json!(["Lease", "2025-03-01", 3, 3]));
    sqlx::raw_sql(
        "INSERT INTO taggings(reading_id,tagger,version,made_at) VALUES(2,'test','2',clock_timestamp());
         INSERT INTO guesses(tagging_id,field,state,value,sure) VALUES(2,'title','found','Lease of the flat',1)",
    )
    .execute(&pool)
    .await
    .unwrap();
    assert_eq!(shown().await, json!(["Lease of the flat", null, 2, 2]));
}

#[tokio::test]
async fn guesses_for_the_time_being_are_shown_only_without_better_ones() {
    let pool = database("retry").await;
    let home = Home {
        name: "test".into(),
        pool: pool.clone(),
        zone: "UTC".into(),
        local: true,
        tagger: None,
        inventory: None,
        files: Arc::new(Local::default()),
    };
    let shown = async || {
        let card = catalog::cards(&home, &[1], false).await.unwrap().pop().unwrap();
        json!([card["title"], card["pages"]])
    };
    let tag = async |reading: i64, title: &str, retry: bool| {
        sqlx::query(
            "WITH t AS (INSERT INTO taggings(reading_id,tagger,version,made_at,retry) VALUES($1,'test','1',clock_timestamp(),$2) RETURNING id)
             INSERT INTO guesses(tagging_id,field,state,value,sure) SELECT id,'title','found',$3,0.9 FROM t",
        )
        .bind(reading)
        .bind(retry)
        .bind(title)
        .execute(&pool)
        .await
        .unwrap();
    };
    seed(&pool, "one", &[page(1, "Lease"), page(2, "Rooms")], &[]).await;
    sqlx::raw_sql("DELETE FROM taggings; UPDATE readings SET finished_at=now()")
        .execute(&pool)
        .await
        .unwrap();
    // Claude is away: the rules' title is better than none, and gives way to a better one.
    tag(1, "Letter", true).await;
    assert_eq!(shown().await, json!(["Letter", 2]));
    tag(1, "Lease of the flat", false).await;
    assert_eq!(shown().await, json!(["Lease of the flat", 2]));
    // It is away again while the paper is tagged and then also read again.
    tag(1, "Letter", true).await;
    assert_eq!(shown().await, json!(["Lease of the flat", 2]));
    sqlx::raw_sql(
        "INSERT INTO readings(paper_id,reader,version,total,started_at,finished_at) VALUES(1,'test','2',1,clock_timestamp(),now());
         INSERT INTO pages(reading_id,number,text,layout) VALUES(2,1,'Lease','{}')",
    )
    .execute(&pool)
    .await
    .unwrap();
    tag(2, "Letter", true).await;
    assert_eq!(shown().await, json!(["Lease of the flat", 2]));
    tag(2, "Lease", false).await;
    assert_eq!(shown().await, json!(["Lease", 1]));
}

#[tokio::test]
async fn a_currency_without_rates_has_no_estimate_from_years_before() {
    let pool = database("gap").await;
    seed(&pool, "bill", &[page(1, "Reikningur")], &[]).await;
    let xml = r#"<Envelope><Cube><Cube time="2008-12-09"><Cube currency="USD" rate="1.29"/><Cube currency="ISK" rate="290"/></Cube><Cube time="2012-05-02"><Cube currency="USD" rate="1.31"/></Cube></Cube></Envelope>"#;
    rates::import(&pool, xml).await.unwrap();
    let mut db = pool.acquire().await.unwrap();
    let card = |date: &str, amount: &str| json!({"id":"1","date":date,"amount":amount});
    let mut cards = [
        card("2008-12-14", "ISK5000"),
        card("2012-05-03", "ISK5000"),
        card("2012-05-05", "EUR10.00"),
    ];
    rates::estimate(&mut db, &mut cards, "2026-12-28".parse().unwrap())
        .await
        .unwrap();
    let days: Vec<_> = cards.iter().map(|c| c["estimate"]["day"].as_str()).collect();
    assert_eq!(days, [Some("2008-12-09"), None, Some("2012-05-02")]);
}

#[tokio::test]
async fn the_same_file_can_come_again_while_its_paper_is_corrected() {
    let pool = database("both").await;
    let home = Home {
        name: "test".into(),
        pool: pool.clone(),
        zone: "UTC".into(),
        local: true,
        tagger: None,
        inventory: None,
        files: Arc::new(Local::default()),
    };
    seed(&pool, "one", &[page(1, "Letter")], &[]).await;
    let revision = catalog::cards(&home, &[1], true).await.unwrap()[0]["revision"].clone();
    let api = serve(home, true).await;
    let mut upload = pool.begin().await.unwrap();
    let take = "INSERT INTO papers(sha256) VALUES('one') ON CONFLICT(sha256) DO UPDATE SET sha256=excluded.sha256";
    sqlx::query(take).execute(&mut *upload).await.unwrap();
    let change = json!({"action":"correct","revision":revision,"key":"title","value":"Lease","place":null});
    let change = Client::new().post(format!("{api}/papers/1/changes")).json(&change);
    let change = tokio::spawn(response(change, 200));
    tokio::time::sleep(std::time::Duration::from_millis(300)).await;
    let file = "INSERT INTO home_papers(home,paper_id,name,media_type) VALUES('test',1,'a.pdf','application/pdf')
                ON CONFLICT(home,paper_id) DO UPDATE SET home=excluded.home";
    sqlx::query(file).execute(&mut *upload).await.unwrap();
    upload.commit().await.unwrap();
    change.await.unwrap();
}

/// Splits, joins and uploads as the screens do.
struct Hands {
    api: String,
    client: Client,
}

impl Hands {
    async fn get(&self, path: &str) -> Value {
        response(self.client.get(format!("{}/{path}", self.api)), 200).await
    }
    async fn arrange(&self, body: Value) -> Value {
        response(self.client.post(format!("{}/arrange", self.api)).json(&body), 200).await
    }
    async fn undo(&self, event: &Value, status: u16) {
        let url = format!("{}/undo/{}", self.api, event["undo"].as_str().unwrap());
        response(self.client.post(url), status).await;
    }
    async fn revision(&self, id: &Value) -> Value {
        let paper = self.get(&format!("papers/{}", id.as_str().unwrap())).await;
        json!({"id":paper["id"], "revision":paper["revision"]})
    }
    /// Sends these files and returns the papers that the screen gets for them.
    async fn upload(&self, files: &[&'static [u8]]) -> Vec<Value> {
        let mut form = Form::new();
        for file in files {
            form = form.part("file", Part::bytes(*file).file_name("again.pdf"));
        }
        let url = format!("{}/uploads", self.api);
        let upload = response(self.client.post(url).multipart(form), 202).await;
        assert_eq!(upload["state"], "done", "{upload}");
        upload["papers"]
            .as_array()
            .unwrap()
            .iter()
            .map(|card| card["id"].clone())
            .collect()
    }
    async fn shown(&self) -> Vec<Value> {
        let catalog = self.get("catalog").await;
        catalog["papers"]
            .as_array()
            .unwrap()
            .iter()
            .map(|card| card["id"].clone())
            .collect()
    }
}

fn home_of(pool: &PgPool, name: &str) -> Home {
    Home {
        name: name.into(),
        pool: pool.clone(),
        zone: "UTC".into(),
        local: true,
        tagger: None,
        inventory: None,
        files: Arc::new(Local::default()),
    }
}

async fn hands(pool: &PgPool) -> Hands {
    Hands {
        api: serve(home_of(pool, "test"), true).await,
        client: Client::new(),
    }
}

pub(crate) async fn stack_to_split(pool: &PgPool) -> String {
    seed(
        pool,
        "original",
        &[page(1, "First"), page(2, "Second"), page(3, "Third")],
        &[],
    )
    .await;
    hands(pool).await.api
}

#[tokio::test]
async fn an_unreadable_file_can_be_found_deleted_restored_and_sent_again() {
    let pool = database("unreadable").await;
    let screen = hands(&pool).await;
    let send = || {
        let file = Part::bytes(b"%PDF-1.5 truncated".as_slice()).file_name("broken.pdf");
        let form = Form::new().part("file", file);
        response(
            screen.client.post(format!("{}/uploads", screen.api)).multipart(form),
            202,
        )
    };
    let upload = send().await;
    assert!(screen.shown().await.is_empty());
    sqlx::query("UPDATE jobs SET tries=2,error='reader refused the file'")
        .execute(&pool)
        .await
        .unwrap();
    let id = json!("1");
    assert_eq!(screen.shown().await, [json!("1")]);
    let failed = screen
        .get(&format!("uploads/{}", upload["job"].as_str().unwrap()))
        .await;
    assert_eq!(failed["state"], "failed");
    sqlx::query("UPDATE jobs SET tries=5,given_up=true")
        .execute(&pool)
        .await
        .unwrap();
    let paper = screen.get("papers/1").await;
    assert_eq!(paper["title"], "broken.pdf");
    assert_eq!(paper["pages"], 0);
    screen.describe("1", "Registration slip").await;
    assert_eq!(
        response(question(&screen.api, "registration"), 200).await["found"][0]["id"],
        "1"
    );
    let delete = || async {
        screen
            .arrange(json!({"action":"delete","paper":screen.revision(&id).await}))
            .await
    };
    let deleted = delete().await;
    assert!(screen.shown().await.is_empty());
    assert_eq!(
        response(question(&screen.api, "registration"), 200).await["found"],
        json!([])
    );
    assert_eq!(screen.get("deleted").await[0]["title"], "broken.pdf");
    screen.undo(&deleted, 204).await;
    assert_eq!(screen.shown().await, [json!("1")]);
    assert_eq!(screen.get("papers/1").await["description"], "Registration slip");
    delete().await;
    assert_eq!(send().await["state"], "waiting");
    let state: String = sqlx::query_scalar("SELECT state FROM home_papers")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(state, "active");
}

#[tokio::test]
async fn a_file_can_come_again_after_its_paper_was_deleted_split_or_joined() {
    let pool = database("comes_back").await;
    let hands = hands(&pool).await;
    let title: Vec<crate::wire::Guess> =
        serde_json::from_value(json!([{"field":"title","state":"found","value":"Lease","sure":1}])).unwrap();
    let pages = [page(1, "First"), page(2, "Second"), page(3, "Third")];
    seed(&pool, "one", &pages, &title).await;
    seed(&pool, "two", &[page(1, "Other")], &title).await;
    let one: &[u8] = include_bytes!("../../tests/papers/manual.pdf");
    let two: &[u8] = include_bytes!("../../tests/papers/rent-letter.pdf");

    for days in [0, 31] {
        let gone = hands
            .arrange(json!({"action":"delete","paper":hands.revision(&json!("1")).await}))
            .await;
        sqlx::query("UPDATE home_papers SET deleted_on=deleted_on-$1 WHERE id=1")
            .bind(days)
            .execute(&pool)
            .await
            .unwrap();
        assert_eq!(hands.shown().await, ["2"]);
        assert_eq!(hands.upload(&[one]).await, ["1"]);
        assert_eq!(hands.shown().await, ["2", "1"]);
        assert_eq!(hands.get("deleted").await, json!([]));
        hands.undo(&gone, 409).await;
    }

    // Each page is shown once, in the paper where it is now.
    let split = json!({"action":"split","paper":hands.revision(&json!("1")).await,"starts":[2],"keep":1});
    let parts = hands.arrange(split).await;
    let [first, rest] = [0, 1].map(|i| parts["papers"][i]["id"].clone());
    assert_eq!(hands.upload(&[one]).await, [first.clone(), rest.clone()]);
    assert_eq!(hands.shown().await, [rest.clone(), first.clone(), json!("2")]);
    let order = json!([{"id":rest,"page":2},{"id":"2","page":1},{"id":rest,"page":1}]);
    let papers = json!([hands.revision(&rest).await, hands.revision(&json!("2")).await]);
    let joined = hands
        .arrange(json!({"action":"join","papers":papers,"order":order}))
        .await;
    let joined = joined["papers"][0]["id"].clone();
    assert_eq!(hands.upload(&[one, two]).await, [first.clone(), joined.clone()]);

    let paper = hands.revision(&first).await;
    hands.arrange(json!({"action":"delete","paper":paper})).await;
    assert_eq!(hands.shown().await, std::slice::from_ref(&joined));
    assert_eq!(hands.upload(&[one]).await, [first.clone(), joined.clone()]);
    assert_eq!(hands.shown().await, [joined, first]);
}

#[tokio::test]
async fn uploading_a_partially_purged_split_files_missing_pages_as_a_new_paper() {
    let pool = database("purged_split").await;
    let hands = hands(&pool).await;
    seed(&pool, "one", &[page(1, "First"), page(2, "Second")], &[]).await;
    let split = hands
        .arrange(json!({"action":"split","paper":hands.revision(&json!("1")).await,"starts":[2],"keep":1}))
        .await;
    let first = &split["papers"][0]["id"];
    let second = &split["papers"][1]["id"];
    hands
        .arrange(json!({"action":"delete","paper":hands.revision(first).await}))
        .await;
    sqlx::query(
        "UPDATE home_papers SET deleted_on=current_date-31,deleted_at=now()-interval '31 days' WHERE state='deleted'",
    )
    .execute(&pool)
    .await
    .unwrap();
    let mut tx = pool.begin().await.unwrap();
    crate::retention::retire(&mut tx).await.unwrap();
    tx.commit().await.unwrap();
    let one: &[u8] = include_bytes!("../../tests/papers/manual.pdf");
    let cards = hands.upload(&[one]).await;
    assert_eq!(cards.len(), 2);
    assert_ne!(&cards[0], first);
    assert_eq!(&cards[1], second);
    assert_eq!(hands.upload(&[one]).await, cards);
    assert_eq!(
        sqlx::query_scalar::<_, i32>("SELECT source_page FROM visible_pages ORDER BY source_page")
            .fetch_all(&pool)
            .await
            .unwrap(),
        [1, 2]
    );
}

#[tokio::test]
async fn an_answer_that_comes_late_does_not_stop_an_undo() {
    let pool = database("late").await;
    let hands = hands(&pool).await;
    seed(&pool, "one", &[page(1, "First"), page(2, "Second")], &[]).await;
    let answer = async || {
        sqlx::raw_sql(
            "INSERT INTO taggings(reading_id,tagger,version,made_at) VALUES(1,'test','2',clock_timestamp());
             INSERT INTO guesses(tagging_id,field,state,value,sure) SELECT max(id),'title','found','Late',1 FROM taggings;
             INSERT INTO readings(paper_id,reader,version,total,started_at) VALUES(1,'test','2',2,clock_timestamp())",
        )
        .execute(&pool)
        .await
        .unwrap();
    };
    let before = hands.revision(&json!("1")).await;
    let again =
        "INSERT INTO readings(paper_id,reader,version,total,started_at) VALUES(1,'test','2',2,clock_timestamp())";
    sqlx::query(again).execute(&pool).await.unwrap();
    // Nothing is new for a person yet, so a correction that is being written is still taken.
    assert_eq!(hands.revision(&json!("1")).await, before);
    let split = json!({"action":"split","paper":before,"starts":[2],"keep":1});
    let parts = hands.arrange(split).await;
    answer().await;
    hands.undo(&parts, 204).await;
    assert_eq!(hands.get("papers/1").await["title"], "Late");
    let gone = hands
        .arrange(json!({"action":"delete","paper":hands.revision(&json!("1")).await}))
        .await;
    let deleted = hands.get("deleted").await;
    answer().await;
    hands.undo(&gone, 204).await;
    hands
        .arrange(json!({"action":"delete","paper":hands.revision(&json!("1")).await}))
        .await;
    let paper = json!({"id":"1","revision":hands.get("deleted").await[0]["revision"]});
    answer().await;
    hands.arrange(json!({"action":"restore","paper":paper})).await;
    assert_eq!(deleted[0]["title"], "Late");
}

#[tokio::test]
async fn a_split_queues_each_output_once_and_not_the_source() {
    let pool = database("queued_split").await;
    let hands = hands(&pool).await;
    seed(&pool, "one", &[page(1, "First"), page(2, "Second")], &[]).await;
    let split = json!({"action":"split","paper":hands.revision(&json!("1")).await,"starts":[2],"keep":1});
    let parts = hands.arrange(split.clone()).await;
    response(hands.client.post(format!("{}/arrange", hands.api)).json(&split), 409).await;
    let jobs: Vec<String> = sqlx::query_scalar("SELECT key FROM jobs WHERE kind='arranged' ORDER BY key")
        .fetch_all(&pool)
        .await
        .unwrap();
    assert_eq!(jobs, ["2", "3"]);
    for card in parts["papers"].as_array().unwrap() {
        assert_ne!(card["title"], "Untitled");
    }
}

#[tokio::test]
async fn a_part_is_dated_as_on_the_day_the_paper_came() {
    let pool = database("arrived").await;
    let hands = hands(&pool).await;
    let bill = "Brightwater Utilities\nBill\nMarch 3, 2020\nPayment due by March 24, 2020\nTotal $28.40";
    let lease = "Lease\nApril 1, 2020\nThe rooms are let from this day.";
    seed(&pool, "one", &[page(1, "First"), page(2, bill), page(3, lease)], &[]).await;
    sqlx::raw_sql("UPDATE papers SET arrived_at='2020-03-10'")
        .execute(&pool)
        .await
        .unwrap();
    let split = json!({"action":"split","paper":hands.revision(&json!("1")).await,"starts":[2, 3],"keep":1});
    let parts = hands.arrange(split).await;
    // Years later that day to pay would be in doubt, and the day the lease begins would be the one it was written on.
    let bill = &parts["papers"][1];
    assert_eq!(bill["due"], "2020-03-24");
    assert!(!bill["unsure"].as_array().unwrap().contains(&json!("due")), "{bill}");
    assert_eq!(parts["papers"][2]["date"], Value::Null, "{parts}");
}

#[tokio::test]
async fn a_list_is_sent_small() {
    let pool = database("small").await;
    let hands = hands(&pool).await;
    for name in ["one".to_owned()]
        .into_iter()
        .chain((0..50).map(|i| format!("paper {i}")))
    {
        seed(&pool, &name, &[page(1, "Letter")], &[]).await;
    }
    let plain = hands.client.get(format!("{}/catalog", hands.api));
    let small = plain
        .try_clone()
        .unwrap()
        .header("accept-encoding", "gzip, deflate, br");
    let plain = plain.send().await.unwrap().bytes().await.unwrap();
    let small = small.send().await.unwrap();
    assert_eq!(small.headers()["content-encoding"], "gzip");
    assert!(small.bytes().await.unwrap().len() * 4 < plain.len());
    let picture = hands
        .client
        .get(format!("{}/papers/1/original", hands.api))
        .header("accept-encoding", "gzip");
    assert!(!picture.send().await.unwrap().headers().contains_key("content-encoding"));
}

#[tokio::test]
async fn an_undo_can_be_asked_for_again_and_changes_nothing_then() {
    let pool = database("undo_again").await;
    let hands = hands(&pool).await;
    seed(&pool, "one", &[page(1, "Letter")], &[]).await;
    let name = async |title: &str| {
        let revision = hands.revision(&json!("1")).await["revision"].clone();
        let change = json!({"action":"correct","key":"title","value":title,"place":null,"revision":revision});
        let url = format!("{}/papers/1/changes", hands.api);
        response(hands.client.post(url).json(&change), 200).await
    };
    let first = name("First").await;
    hands.undo(&first, 204).await;
    name("Second").await;
    hands.undo(&first, 204).await;
    assert_eq!(hands.get("papers/1").await["title"], "Second");
    let delete = async || {
        let paper = hands.revision(&json!("1")).await;
        hands.arrange(json!({"action":"delete","paper":paper})).await
    };
    let gone = delete().await;
    hands.undo(&gone, 204).await;
    delete().await;
    hands.undo(&gone, 204).await;
    assert_eq!(hands.shown().await, [] as [Value; 0]);
}

#[tokio::test]
#[ignore = "Needs the invented corpus in PAPERS_CORPUS and a disposable TEST_DATABASE_URL"]
async fn measure_search() -> anyhow::Result<()> {
    let pool = database("measure").await;
    let corpus = PathBuf::from(env::var("PAPERS_CORPUS")?);
    let read = |file: &str| -> anyhow::Result<Value> { Ok(serde_json::from_slice(&fs::read(corpus.join(file))?)?) };
    let key = read("key.json")?;
    let questions = read("questions.json")?;
    let today: NaiveDate = "2026-12-28".parse()?;
    let mut names = std::collections::HashMap::new();
    for item in key.as_array().unwrap() {
        let file = item["file"].as_str().unwrap();
        let total = item["pages"].as_u64().unwrap() as u32;
        let mut pages = vec![];
        for n in 1..=total {
            let text = fs::read_to_string(corpus.join(format!("pages/{file}.p{n}.txt")))?;
            pages.push(page(n, &text));
        }
        let tagged = tagger::answer(&ToTag {
            known: vec![],
            pages: pages.iter().take(5).cloned().collect(),
            total,
            arrived: today,
            home_currency: "USD".into(),
            again: false,
            images: vec![],
        });
        let id = seed(&pool, file, &pages, &tagged.guesses).await;
        names.insert(id.to_string(), item["id"].as_str().unwrap());
    }
    for count in [names.len(), 5000] {
        if count == 5000 {
            let mut filler = read("filler.json")?;
            for f in filler.as_array_mut().unwrap() {
                f["layout"] = json!(page(1, f["text"].as_str().unwrap()));
            }
            let mut tx = pool.begin().await?;
            sqlx::query("CREATE TEMP TABLE copies AS SELECT i::bigint, f.item
                FROM generate_series($2::integer,5000) i JOIN jsonb_array_elements($1::jsonb) WITH ORDINALITY AS f(item,n)
                ON f.n=1+(i%$3)")
                .bind(DbJson(&filler)).bind(names.len() as i32 + 1).bind(filler.as_array().unwrap().len() as i32).execute(&mut *tx).await?;
            sqlx::raw_sql(
                "INSERT INTO papers(id,sha256) OVERRIDING SYSTEM VALUE SELECT i,i::text FROM copies;
                 INSERT INTO home_papers(id,home,paper_id,name,media_type) OVERRIDING SYSTEM VALUE
                    SELECT i,'test',i,'copy.pdf','application/pdf' FROM copies;
                 INSERT INTO readings(id,paper_id,reader,version,total,started_at) OVERRIDING SYSTEM VALUE SELECT i,i,'test','1',1,now() FROM copies;
                 INSERT INTO pages(reading_id,number,text,layout) SELECT i,1,item->>'text',item->'layout' FROM copies;
                 INSERT INTO taggings(id,reading_id,tagger,version,made_at) OVERRIDING SYSTEM VALUE SELECT i,i,'test','1',now() FROM copies;
                 INSERT INTO guesses SELECT i,field,'found',item->>field,1,NULL FROM copies CROSS JOIN unnest(ARRAY['title','sender','kind','date']) field;"
            ).execute(&mut *tx).await?;
            tx.commit().await?;
        }
        sqlx::raw_sql("ANALYZE papers, home_papers, paper_pages, readings, pages, taggings, guesses, corrections")
            .execute(&pool)
            .await?;
        let (mut first, mut three) = (0, 0);
        let mut times = vec![];
        for test in questions["test"].as_array().unwrap() {
            let q = test["q"].as_str().unwrap();
            let start = Instant::now();
            let answer = search::find(&home_of(&pool, "test"), q, today).await.unwrap();
            times.push(start.elapsed().as_secs_f64() * 1000.);
            if count == 5000 {
                println!("{} {:.1} ms", test["n"], times.last().unwrap());
            }
            {
                let hits = ["found", "almost"]
                    .into_iter()
                    .flat_map(|k| answer[k].as_array().unwrap())
                    .take(3)
                    .map(|hit| names.get(hit["id"].as_str().unwrap()).copied().unwrap_or("filler"))
                    .collect::<Vec<_>>();
                let rank = hits
                    .iter()
                    .position(|name| test["want"].as_array().unwrap().iter().any(|w| w == *name));
                first += usize::from(rank == Some(0));
                three += usize::from(rank.is_some());
                println!(
                    "{} {rank:?} {hits:?} {} exact",
                    test["n"],
                    answer["found"].as_array().unwrap().len()
                );
            }
        }
        times.sort_by(f64::total_cmp);
        println!(
            "{count} papers: first {first}, top three {three}; ms median {:.1}, p95 {:.1}, max {:.1}",
            (times[19] + times[20]) / 2.,
            times[37],
            times[39]
        );
    }
    Ok(())
}
