use super::*;
use crate::{
    reader,
    records::scans::{Action, change, selection},
};

#[test]
fn only_selected_scans_and_only_by_request() {
    assert_eq!(selection(&["7", "2"]).unwrap(), (vec![2, 7], Action::Preview));
    assert_eq!(selection(&["7", "--apply"]).unwrap().1, Action::Apply);
    assert_eq!(selection(&["7", "--undo"]).unwrap().1, Action::Undo);
    for args in [
        &[][..],
        &["--apply"],
        &["0"],
        &["-1"],
        &["7", "7"],
        &["7", "--undo", "--apply"],
    ] {
        assert!(selection(args).is_err());
    }
}

async fn camera() -> String {
    let app = Router::new()
        .route(
            "/read",
            post(|Query(asked): Query<BTreeMap<String, u32>>, file: Bytes| async move {
                let n = asked["from"];
                assert_eq!(asked["to"], n);
                let total = if page_reader::photo_group(&file) { 2 } else { 1 };
                let mut read = made_up(&World::default(), &format!("photo:{total}"), n..=n);
                read.by = reader::about();
                let page = &mut read.pages[0];
                page.source = Source::Picture;
                page.scan = Some("5:photo".into());
                page.width = 450.;
                if n == 1 {
                    page.lines.clear();
                } else {
                    page.lines[0].text.push_str(" and more");
                }
                Json(read)
            }),
        )
        .route(
            "/remap",
            post(|body: Bytes| async move {
                let len = u32::from_le_bytes(body[..4].try_into().unwrap()) as usize;
                let quads: Vec<Quad> = serde_json::from_slice(&body[4..4 + len]).unwrap();
                let len2 = u32::from_le_bytes(body[4 + len..8 + len].try_into().unwrap()) as usize;
                let (legacy, saved): (bool, String) = serde_json::from_slice(&body[8 + len..8 + len + len2]).unwrap();
                assert!(legacy);
                assert_eq!(saved, "5:photo");
                let moved = quads
                    .into_iter()
                    .map(|q| (q[0][1] < 0.9).then(|| q.map(|[x, y]| [x, y / 2.])))
                    .collect::<Vec<_>>();
                Json((reader::about(), moved))
            }),
        );
    let socket = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}", socket.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(socket, app).await.unwrap() });
    url
}

async fn photo(records: &Records, pair: bool) -> i64 {
    let mut png = std::io::Cursor::new(vec![]);
    image::RgbImage::new(33, 45)
        .write_to(&mut png, image::ImageFormat::Png)
        .unwrap();
    let file = if pair {
        crate::api::photos::from_pictures(&[png.get_ref(), png.get_ref()]).unwrap()
    } else {
        png.into_inner()
    };
    let hash = records.files.put(file.into()).await.unwrap();
    let store = &records.store;
    let paper = store.take_in(&hash).await.unwrap();
    sqlx::query("DELETE FROM jobs WHERE kind='paper' AND key=$1")
        .bind(paper.to_string())
        .execute(&store.pool())
        .await
        .unwrap();
    let id = sqlx::query_scalar(
        "INSERT INTO home_papers(home,paper_id,name,media_type) VALUES('home',$1,'photo',$2) RETURNING id",
    )
    .bind(paper)
    .bind(if pair { "application/pdf" } else { "image/png" })
    .fetch_one(&store.pool())
    .await
    .unwrap();
    let total = if pair { 2 } else { 1 };
    let mut read = made_up(&World::default(), &format!("photo:{total}"), 1..=total);
    read.by = about("pp-ocrv6-small", 4);
    for page in &mut read.pages {
        page.source = Source::Picture;
    }
    let place = Place {
        page: 1,
        quad: read.pages[0].lines[0].quad,
    };
    let now = store.now().await.unwrap();
    let reading = store.add_pages(paper, None, &read, now).await.unwrap().unwrap();
    let mut guess = title("Tea");
    guess.place = Some(place.clone());
    store
        .add_guesses(
            reading,
            &Tagged {
                by: about("tagger", 1),
                guesses: vec![guess],
                choices: vec![],
                paystub: None,
                retry: false,
                bill: Some(Bill {
                    currency: Some("USD".into()),
                    total: Some(Printed {
                        amount: 400,
                        place: place.clone(),
                    }),
                    difference: None,
                    sure: true,
                    unread: vec![place.clone()],
                    lines: vec![BillLine {
                        id: None,
                        kind: LineKind::Item,
                        name: "Tea".into(),
                        quantity: None,
                        unit_price: None,
                        amount: 400,
                        place: place.clone(),
                        amount_place: place.clone(),
                    }],
                }),
            },
            now,
        )
        .await
        .unwrap();
    store
        .correct(paper, HOME, "title", Some("Mine"), Some(&place))
        .await
        .unwrap();
    id
}

#[tokio::test]
async fn selected_scans_preserve_words_places_and_originals_and_undo_exactly() -> Result<()> {
    let (records, world) = start().await;
    let pool = records.store.pool();
    let reader = camera().await;
    let service = Some((records.files.as_ref(), reader.as_str()));
    sqlx::query("INSERT INTO home_papers(home,name,media_type) VALUES('home','derived','')")
        .execute(&pool)
        .await?;
    let id = photo(&records, true).await;
    let other = photo(&records, false).await;
    let originals = world.lock().unwrap().files.clone();
    sqlx::query("INSERT INTO reread_text VALUES($1,1,'Prior reading')")
        .bind(id)
        .execute(&pool)
        .await?;
    let state = async || -> Result<Value> {
        Ok(sqlx::query_scalar(
            "SELECT jsonb_build_array(r.id,r.version,p.layout,e.value,e.place,e.guessed_place,b.line_id,b.place,
              s.text,tot.total_place,tot.unread,other.version,back.text)
             FROM visible_papers v JOIN readings r ON v.reading=r.id JOIN pages p ON p.reading_id=r.id AND p.number=1
             JOIN pages back ON back.reading_id=r.id AND back.number=2
             JOIN effective_fields e ON e.filing_id=v.id JOIN visible_bill_lines b ON b.filing_id=v.id
             JOIN bills tot ON tot.tagging_id=v.tagging JOIN reread_text s ON s.filing_id=v.id
             JOIN visible_papers o ON o.id=$2 JOIN readings other ON other.id=o.reading WHERE v.id=$1",
        )
        .bind(id)
        .bind(other)
        .fetch_one(&pool)
        .await?)
    };
    let before = state().await?;
    change(&pool, &[id], Action::Preview, service).await?;
    assert_eq!(state().await?, before);
    assert!(change(&pool, &[id, 999], Action::Apply, service).await.is_err());
    assert_eq!(state().await?, before);
    change(&pool, &[id], Action::Apply, service).await?;
    let after = state().await?;
    assert_eq!(after[1], "5");
    assert_eq!(after[2]["lines"][0]["text"], "photo by 0");
    assert_eq!(after[2]["width"], 450.);
    assert_eq!(after[3], "Mine");
    assert_eq!(after[6], before[6]);
    assert_eq!(after[8], "Prior reading");
    assert_eq!(after[11], "4");
    assert_eq!(after[12], "photo by 0 and more");
    for place in [
        &after[2]["lines"][0],
        &after[4],
        &after[5],
        &after[7],
        &after[9],
        &after[10][0],
    ] {
        assert!((place["quad"][0][1].as_f64().unwrap() - 0.05).abs() < 0.00001);
    }
    assert!(change(&pool, &[id], Action::Apply, service).await.is_err());
    assert!(change(&pool, &[id, other], Action::Undo, None).await.is_err());
    assert_eq!(state().await?, after);
    change(&pool, &[id], Action::Undo, None).await?;
    assert_eq!(state().await?, before);
    assert!(change(&pool, &[id], Action::Undo, None).await.is_err());
    change(&pool, &[id], Action::Apply, service).await?;
    records.store.correct(1, HOME, "title", Some("Later"), None).await?;
    assert!(change(&pool, &[id], Action::Undo, None).await.is_err());
    assert_eq!(state().await?[3], "Later");
    assert_eq!(world.lock().unwrap().files, originals);
    Ok(())
}

#[tokio::test]
async fn an_ordinary_new_reading_also_projects_previous_scan_marks() -> Result<()> {
    let (records, _) = start().await;
    let mut records = Arc::into_inner(records).unwrap();
    records.reader = camera().await;
    let id = photo(&records, false).await;
    let mut read = made_up(&World::default(), "photo:1", 1..=1);
    read.by = reader::about();
    read.pages[0].source = Source::Picture;
    read.pages[0].scan = Some("5:photo".into());
    let now = records.store.now().await?;
    let reading = records.store.add_pages(id, None, &read, now).await?.unwrap();
    let marks = records.moved(id, reading).await.unwrap();
    assert!(!marks.is_empty());
    for mark in marks {
        assert_eq!(mark.to.unwrap()[0][1], 0.05);
    }
    Ok(())
}

#[tokio::test]
async fn a_late_correction_must_be_moved_before_the_scan_can_take_over() -> Result<()> {
    let (records, _) = start().await;
    let mut records = Arc::into_inner(records).unwrap();
    records.reader = camera().await;
    let id = photo(&records, false).await;
    let mut read = made_up(&World::default(), "photo:1", 1..=1);
    read.by = reader::about();
    read.pages[0].source = Source::Picture;
    read.pages[0].scan = Some("5:photo".into());
    let now = records.store.now().await?;
    let reading = records.store.add_pages(id, None, &read, now).await?.unwrap();
    let moved = records.moved(id, reading).await.unwrap();
    sqlx::query("UPDATE corrections SET place=jsonb_set(place,'{quad,0,1}','0.15')")
        .execute(&records.store.pool())
        .await?;
    let tagged = Tagged {
        by: about("tagger", 1),
        guesses: vec![title("Test")],
        choices: vec![],
        paystub: None,
        retry: false,
        bill: None,
    };
    assert!(
        !records
            .store
            .add_guesses_and_move(reading, &tagged, now, &moved)
            .await?
    );
    let moved = records.moved(id, reading).await.unwrap();
    assert!(
        records
            .store
            .add_guesses_and_move(reading, &tagged, now, &moved)
            .await?
    );
    let value: f64 = sqlx::query_scalar("SELECT (place#>>'{quad,0,1}')::double precision FROM corrections")
        .fetch_one(&records.store.pool())
        .await?;
    assert!((value - 0.075).abs() < 0.0001);
    for version in [4, 5] {
        read.by = about("pp-ocrv6-small", version);
        read.pages[0].scan = (version == 5).then(|| "5:different".into());
        let later = records
            .store
            .add_pages(id, None, &read, records.store.now().await?)
            .await?
            .unwrap();
        assert!(matches!(records.moved(id, later).await, Err(Trouble::Failed(_))));
    }
    Ok(())
}

#[tokio::test]
async fn an_older_photo_group_waits_for_the_last_page_before_moving_corrections() -> Result<()> {
    let (records, world) = start().await;
    let mut records = Arc::into_inner(records).unwrap();
    let app = Router::new().route(
        "/marks",
        post(|Query(ask): Query<BTreeMap<String, String>>| async move {
            let quads: Vec<Quad> = serde_json::from_str(&ask["quads"]).unwrap();
            Json(
                quads
                    .into_iter()
                    .map(|q| q.map(|[x, y]| [x, y / 2.]))
                    .collect::<Vec<_>>(),
            )
        }),
    );
    let socket = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
    records.reader = format!("http://{}", socket.local_addr()?);
    tokio::spawn(async move { axum::serve(socket, app).await.unwrap() });
    let id = photo(&records, true).await;
    let pool = records.store.pool();
    sqlx::query("UPDATE readings SET version='2'").execute(&pool).await?;
    let mut read = made_up(&World::default(), "photo:10", 1..=8);
    read.by = about("pp-ocrv6-small", 4);
    let now = records.store.now().await?;
    let reading = records.store.add_pages(id, None, &read, now).await?.unwrap();
    records.understand(id).await.unwrap();
    assert!(world.lock().unwrap().again.is_empty());
    read.pages = made_up(&World::default(), "photo:10", 9..=10).pages;
    records.store.add_pages(id, Some(reading), &read, now).await?;
    records.understand(id).await.unwrap();
    assert_eq!(world.lock().unwrap().again.len(), 1);
    let (version, y, count): (String, f64, i64) = sqlx::query_as(
        "SELECT r.version,(c.place#>>'{quad,0,1}')::double precision,
        (SELECT count(*) FROM guesses g JOIN taggings t ON g.tagging_id=t.id WHERE t.reading_id=r.id)
        FROM source_readings s JOIN readings r ON s.id=r.id JOIN corrections c ON c.paper_id=s.paper_id",
    )
    .fetch_one(&pool)
    .await?;
    assert_eq!((version.as_str(), count), ("4", 1));
    assert!((y - 0.05).abs() < 0.0001);
    Ok(())
}

#[tokio::test]
async fn a_temporary_answer_does_not_move_places_until_the_scan_is_visible() -> Result<()> {
    let (records, world) = start().await;
    let mut records = Arc::into_inner(records).unwrap();
    records.reader = camera().await;
    let id = photo(&records, false).await;
    let mut read = made_up(&World::default(), "photo:1", 1..=1);
    read.by = reader::about();
    read.pages[0].source = Source::Picture;
    read.pages[0].scan = Some("5:photo".into());
    let now = records.store.now().await?;
    records.store.add_pages(id, None, &read, now).await?;
    let state = || async {
        sqlx::query_as::<_, (String, Vec<f64>)>(
            "SELECT version, ARRAY(SELECT (place#>>'{quad,0,1}')::double precision FROM corrections ORDER BY id)
           FROM readings r JOIN source_readings s ON r.id=s.id WHERE r.paper_id=$1",
        )
        .bind(id)
        .fetch_one(&records.store.pool())
        .await
        .unwrap()
    };
    let previous = state().await;
    assert_eq!(previous.0, "4");
    world.lock().unwrap().fallback = true;
    records.understand(id).await.unwrap();
    assert_eq!(state().await, previous);
    let mut place = Place {
        page: 1,
        quad: read.pages[0].lines[0].quad,
    };
    place.quad[0][1] = 0.12;
    records
        .store
        .correct(id, HOME, "sender", Some("Shop"), Some(&place))
        .await?;
    let (_, old) = state().await;
    world.lock().unwrap().fallback = false;
    records.understand(id).await.unwrap();
    let (version, places) = state().await;
    assert_eq!(version, "5");
    assert_eq!(places.len(), 2);
    for (place, before) in places.iter().zip(old) {
        assert!((place - before / 2.).abs() < 0.0001);
    }
    Ok(())
}

#[tokio::test]
async fn a_failed_remap_never_calls_the_tagger() -> Result<()> {
    let (records, world) = start().await;
    let mut records = Arc::into_inner(records).unwrap();
    let id = photo(&records, false).await;
    let mut read = made_up(&World::default(), "photo:1", 1..=1);
    read.by = reader::about();
    read.pages[0].source = Source::Picture;
    read.pages[0].scan = Some("5:photo".into());
    let now = records.store.now().await?;
    let reading = records.store.add_pages(id, None, &read, now).await?.unwrap();
    let app = Router::new().route("/remap", post(|| async { StatusCode::SERVICE_UNAVAILABLE }));
    let socket = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
    records.reader = format!("http://{}", socket.local_addr()?);
    tokio::spawn(async move { axum::serve(socket, app).await.unwrap() });
    assert!(matches!(records.understand(id).await, Err(Trouble::Outage(_))));
    records.reader = camera().await;
    sqlx::query("UPDATE corrections SET place=jsonb_set(place,'{quad,0,1}','0.95')")
        .execute(&records.store.pool())
        .await?;
    for _ in 0..2 {
        assert!(matches!(records.understand(id).await,
            Err(Trouble::Failed(message)) if message.contains("would lose a saved place")));
    }
    assert!(world.lock().unwrap().again.is_empty());
    assert!(records.store.tagging_needs_retry(reading).await?.is_none());
    Ok(())
}

#[tokio::test]
async fn a_scan_cannot_discard_a_correction_or_change_another_paper() -> Result<()> {
    let (records, _) = start().await;
    let pool = records.store.pool();
    let reader = camera().await;
    let service = Some((records.files.as_ref(), reader.as_str()));
    let id = photo(&records, false).await;
    sqlx::query("INSERT INTO home_papers(home,paper_id,name,media_type) VALUES('other',1,'photo','image/png')")
        .execute(&pool)
        .await?;
    assert!(change(&pool, &[id], Action::Apply, service).await.is_err());
    sqlx::raw_sql(
        "DELETE FROM paper_pages WHERE filing_id=2; DELETE FROM home_papers WHERE id=2;
        UPDATE corrections SET place=jsonb_set(place,'{quad,0,1}','0.95')",
    )
    .execute(&pool)
    .await?;
    let err = change(&pool, &[id], Action::Apply, service).await.unwrap_err();
    assert!(format!("{err:#}").contains("would lose a saved place"), "{err:#}");
    assert_eq!(records.store.reading(1, true).await?.unwrap().version, "4");
    Ok(())
}
