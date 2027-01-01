use super::*;
use crate::api::{arrange, tests::database};

#[test]
fn require_full_hashes_and_match_each_file_once() {
    let hash = "ab".repeat(32);
    let upper = hash.to_uppercase();
    for invalid in [&[][..], &["--apply", "token"], &[&hash, "abc"], &[&"x".repeat(64)]] {
        assert!(selection(invalid).is_err());
    }
    assert_eq!(
        selection(&[&hash, &upper, "--apply", "token"]).unwrap(),
        (vec![hash.clone()], Some("token"))
    );
}

#[tokio::test]
async fn only_new_unshared_originals_in_this_home_can_move_and_only_at_the_previewed_revision() {
    let pool = database("batch_delete").await;
    let home = Home {
        name: "here".into(),
        pool: pool.clone(),
        files: std::sync::Arc::new(crate::files::Folder("unused".into())),
        zone: "UTC".into(),
        local: true,
        tagger: None,
        inventory: None,
    };
    sqlx::raw_sql(
        "INSERT INTO papers(sha256) SELECT lpad(n::text,64,'0') FROM generate_series(1,16) n;
         INSERT INTO home_papers(home,paper_id,name,media_type)
            SELECT CASE WHEN id=3 THEN 'elsewhere' ELSE 'here' END,id,'test.pdf','application/pdf' FROM papers ORDER BY id;
         INSERT INTO readings(paper_id,reader,version,total,started_at)
            SELECT id,'test','1',1,now() FROM papers;
         INSERT INTO pages(reading_id,number,text,layout) SELECT id,1,'Example','{}' FROM readings WHERE paper_id<>12;
         INSERT INTO uploads(job,home) VALUES('first','here'),('repeat','here'),('other','elsewhere');
         INSERT INTO upload_parts(job,position,filing_id,already_here)
            SELECT CASE WHEN id=3 THEN 'other' ELSE 'first' END,id,id,CASE WHEN id<>4 THEN id=13 END
            FROM home_papers WHERE id<>14;
         INSERT INTO upload_parts(job,position,filing_id,already_here) VALUES('repeat',0,5,true);
         INSERT INTO home_papers(home,paper_id,name,media_type) VALUES('elsewhere',6,'another.pdf','application/pdf');
         INSERT INTO receipt_versions(scan,digital) VALUES(7,8);
         UPDATE home_papers SET state='deleted' WHERE id=9;
         UPDATE home_papers SET state='superseded' WHERE id=10;
         INSERT INTO home_papers(home,name,media_type) VALUES('here','joined.pdf','application/pdf');
         INSERT INTO paper_pages VALUES(18,1,10,1),(18,2,11,1);
         INSERT INTO photo_files(filing_id,number,sha256,name,media_type)
            SELECT 18,1,sha256,'photo.jpg','image/jpeg' FROM papers WHERE id=15;",
    )
    .execute(&pool)
    .await
    .unwrap();
    let mut hashes: Vec<_> = (1..=15).map(|n| format!("{n:064}")).collect();
    hashes.push("f".repeat(64));
    let (count, preview) = run(&home, &hashes, None).await.unwrap();
    assert_eq!(count, 2);
    sqlx::query("UPDATE home_papers SET revision='newer' WHERE id=2")
        .execute(&pool)
        .await
        .unwrap();
    assert!(run(&home, &hashes, Some(&preview)).await.is_err());
    let actions = || sqlx::query_scalar::<_, i64>("SELECT count(*) FROM arrangements").fetch_one(&pool);
    assert_eq!(actions().await.unwrap(), 0);
    let (_, preview) = run(&home, &hashes, None).await.unwrap();
    run(&home, &hashes, Some(&preview)).await.unwrap();
    assert!(run(&home, &hashes, Some(&preview)).await.is_err());
    assert_eq!(actions().await.unwrap(), 2);
    let changed: Vec<(i64, String)> = sqlx::query_as(
        "SELECT h.id,a.token FROM home_papers h JOIN arranged_papers a ON h.id=a.filing_id
         WHERE h.state='deleted' AND h.deleted_title IS NOT NULL AND h.deleted_on IS NOT NULL AND h.deleted_at IS NOT NULL
           AND h.revision=a.revision AND h.revision<>'newer' AND a.prior_state='active' ORDER BY h.id",
    )
    .fetch_all(&pool)
    .await
    .unwrap();
    assert_eq!(changed.iter().map(|row| row.0).collect::<Vec<_>>(), [1, 2]);
    for (_, token) in changed {
        assert!(arrange::undo(&home, &token).await.unwrap());
    }
    let (count, preview) = run(&home, &hashes, None).await.unwrap();
    assert_eq!(count, 2);
    sqlx::query("INSERT INTO upload_parts(job,position,filing_id,already_here) VALUES('repeat',1,1,true)")
        .execute(&pool)
        .await
        .unwrap();
    assert!(run(&home, &hashes, Some(&preview)).await.is_err());
    assert_eq!(run(&home, &hashes, None).await.unwrap().0, 1);
}
