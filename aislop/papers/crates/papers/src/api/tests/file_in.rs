use super::*;
use crate::api::file_in::send as send_in;
use std::time::Duration;

/// Reads and tags what is there, as the records service does, and says how many papers waited at most.
async fn work(pool: PgPool) -> i64 {
    let mut most = 0;
    while most < 100 {
        let waiting: Vec<(i64, String)> = sqlx::query_as(
            "SELECT p.id, h.name FROM papers p JOIN home_papers h ON h.paper_id=p.id JOIN jobs j ON j.key=p.id::text
             WHERE j.error IS NULL AND NOT EXISTS (SELECT FROM readings r WHERE r.paper_id=p.id)",
        )
        .fetch_all(&pool)
        .await
        .unwrap();
        most = most.max(waiting.len() as i64);
        for (id, name) in waiting {
            if name == "locked.pdf" {
                sqlx::query("UPDATE jobs SET tries=2, error='PasswordError' WHERE key=$1")
                    .bind(id.to_string())
                    .execute(&pool)
                    .await
                    .unwrap();
                continue;
            }
            sqlx::query(
                "WITH r AS (INSERT INTO readings(paper_id,reader,version,total,started_at,finished_at) VALUES($1,'test','1',1,now(),now()) RETURNING id),
                 t AS (INSERT INTO taggings(reading_id,tagger,version,made_at) SELECT id,'test','1',now() FROM r)
                 INSERT INTO pages(reading_id,number,text,layout) SELECT id,1,'Rent','{}' FROM r",
            )
            .bind(id)
            .execute(&pool)
            .await
            .unwrap();
        }
        let done: bool = sqlx::query_scalar("SELECT EXISTS (SELECT FROM all_sent)")
            .fetch_one(&pool)
            .await
            .unwrap();
        if done {
            break;
        }
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
    most
}

#[tokio::test]
async fn files_from_another_archive_come_one_by_one_and_each_once() {
    let pool = database("file_in").await;
    sqlx::raw_sql("CREATE TABLE all_sent()").execute(&pool).await.unwrap();
    let folder = tempfile::tempdir().unwrap();
    let kept = tempfile::tempdir().unwrap();
    let home = Home {
        name: "test".into(),
        pool: pool.clone(),
        zone: "UTC".into(),
        local: false,
        tagger: None,
        inventory: None,
        files: Arc::new(crate::files::Folder(kept.path().into())),
    };
    let rent = include_bytes!("../../../tests/papers/rent-letter.pdf").as_slice();
    let water = include_bytes!("../../../tests/papers/cn-water.jpg").as_slice();
    let file = |name: &str, content: &[u8]| {
        let path = folder.path().join(name);
        fs::write(&path, content).unwrap();
        path.to_str().unwrap().to_owned()
    };
    let good = [
        file("家賃 \"May\"; 2026.pdf", rent),
        file("water.jpg", water),
        file("the same rent.pdf", rent),
    ];
    let worker = tokio::spawn(work(pool.clone()));
    let send = async |files: &[String]| {
        let files: Vec<&str> = files.iter().map(String::as_str).collect();
        send_in(home.clone(), &files, Duration::from_millis(5)).await
    };
    send(&good).await.unwrap();
    let sizes: Vec<i64> = sqlx::query_scalar(
        "SELECT p.bytes FROM papers p JOIN home_papers h ON h.paper_id=p.id WHERE h.origin='File-in' ORDER BY h.id",
    )
    .fetch_all(&pool)
    .await
    .unwrap();
    assert_eq!(sizes, [rent.len() as i64, water.len() as i64]);
    let bad = [
        file("letter.docx", b"PK"),
        file("locked.pdf", b"%PDF-1.7 locked"),
        good[0].clone(),
    ];
    let error = send(&bad).await.unwrap_err().to_string();
    assert_eq!(error, "2 of 3 files are not in or cannot be read");
    let days = [
        "--emailed".to_owned(),
        "2026-05-02T03:00:00Z".into(),
        good[0].clone(),
        good[1].clone(),
    ];
    send(&days).await.unwrap();
    let emailed: Vec<(i64, String)> = sqlx::query_as("SELECT filing_id,day::text FROM email_days")
        .fetch_all(&pool)
        .await
        .unwrap();
    assert_eq!(emailed, [(1, "2026-05-02".to_owned())]);
    assert!(send(&days[..2]).await.is_err());
    sqlx::raw_sql("INSERT INTO all_sent DEFAULT VALUES")
        .execute(&pool)
        .await
        .unwrap();
    assert_eq!(worker.await.unwrap(), 1);

    let papers: Vec<(String, String, String)> = sqlx::query_as(
        "SELECT p.sha256, h.name, h.media_type FROM home_papers h JOIN papers p ON p.id=h.paper_id WHERE h.home='test' ORDER BY h.id",
    )
    .fetch_all(&pool)
    .await
    .unwrap();
    let paper = |content: &[u8], name: &str, media: &str| (crate::files::sha256(content), name.into(), media.into());
    assert_eq!(
        papers,
        [
            paper(rent, "家賃 May 2026.pdf", "application/pdf"),
            paper(water, "water.jpg", "image/jpeg"),
            paper(b"%PDF-1.7 locked", "locked.pdf", "application/pdf"),
        ]
    );
    for (hash, content) in [(&papers[0].0, rent), (&papers[1].0, water)] {
        assert_eq!(fs::read(kept.path().join(hash)).unwrap(), content);
    }
    fs::remove_dir_all(kept.path()).unwrap();
    let error = send(&good[1..2]).await.unwrap_err().to_string();
    assert_eq!(error, "Papers is unavailable");
}
