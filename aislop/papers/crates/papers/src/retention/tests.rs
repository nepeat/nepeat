use super::*;
use crate::{
    api::tests::database,
    files::{Current, Folder, sha256},
};
use std::sync::Arc;

async fn add(pool: &PgPool, store: &Current, bytes: &'static str, home: &str) -> Result<i64> {
    let mut tx = pool.begin().await?;
    let hash = store.put_in(&mut tx, Bytes::from_static(bytes.as_bytes())).await?;
    let id = sqlx::query_scalar(
        "WITH original AS (INSERT INTO papers(sha256) VALUES ($1)
             ON CONFLICT(sha256) DO UPDATE SET sha256=excluded.sha256 RETURNING id)
         INSERT INTO home_papers(paper_id,home,name,media_type) SELECT id,$2,'Paper','application/pdf' FROM original
         RETURNING id",
    )
    .bind(hash)
    .bind(home)
    .fetch_one(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(id)
}

async fn expire(pool: &PgPool, ids: &[i64]) -> Result<()> {
    sqlx::query("UPDATE home_papers SET state='deleted',deleted_on=current_date-31,deleted_at=now()-interval '31 days' WHERE id=ANY($1)")
        .bind(ids).execute(pool).await?;
    Ok(())
}

async fn remaining(pool: &PgPool) -> Result<Vec<i64>> {
    Ok(sqlx::query_scalar("SELECT id FROM home_papers ORDER BY id")
        .fetch_all(pool)
        .await?)
}

#[tokio::test]
async fn purge_unlinks_the_thumbnail_with_the_last_copy_of_the_original() -> Result<()> {
    let pool = database("preview_purge").await;
    let dir = tempfile::tempdir()?;
    let raw = Arc::new(Folder(dir.path().into()));
    let store = Current(pool.clone(), raw.clone());
    let first = add(&pool, &store, "thumbnail source", "a").await?;
    let second = add(&pool, &store, "thumbnail source", "b").await?;
    let hash = sha256(b"thumbnail source");
    raw.save_preview(&hash, Bytes::from_static(b"thumbnail")).await?;
    expire(&pool, &[first]).await?;
    purge(&pool, raw.as_ref()).await?;
    assert!(raw.preview(&hash).await?.is_some());
    expire(&pool, &[second]).await?;
    purge(&pool, raw.as_ref()).await?;
    assert!(raw.preview(&hash).await?.is_none());
    Ok(())
}

#[tokio::test]
async fn requested_removal_resumes_in_small_batches_and_does_not_wait_for_the_store() -> Result<()> {
    let pool = database("requested_bulk").await;
    let folder = tempfile::tempdir()?;
    let raw = Arc::new(Folder(folder.path().into()));
    let store = Current(pool.clone(), raw.clone());
    let hashes: Vec<_> = (0..2001)
        .map(|n| {
            let content = format!("Invented receipt {n}");
            let hash = sha256(content.as_bytes());
            std::fs::write(folder.path().join(&hash), content).unwrap();
            hash
        })
        .collect();
    let rows: Vec<(i64, String)> = sqlx::query_as(
        "WITH originals AS (INSERT INTO papers(sha256) SELECT unnest($1::text[]) RETURNING id)
         INSERT INTO home_papers(home,paper_id,name,media_type,state,deleted_on,deleted_at)
         SELECT 'a',id,'Receipt','application/pdf','deleted',current_date,now() FROM originals RETURNING id,revision",
    )
    .bind(&hashes)
    .fetch_all(&pool)
    .await?;
    let (ids, revisions): (Vec<_>, Vec<_>) = rows.into_iter().unzip();
    requested::enqueue(&pool, "a", &ids, &revisions).await?;
    assert_eq!(requested::progress(&pool, "b").await?["pending"], 0);
    let first = loop {
        assert!(requested::step(&pool, "a").await?);
        let status = requested::progress(&pool, "a").await?;
        if status["pending"] != 2001 {
            break status;
        }
        sleep(Duration::from_millis(50)).await;
    };
    assert_eq!(first["pending"], 1977);
    assert_eq!(first["files"], 24);
    let extra = add(&pool, &store, "new upload", "a").await?;
    let queue = job_queue::Queue::new(pool.clone());
    let worker = requested::unlinks(&queue, pool.clone(), raw.as_ref());
    let finish = async {
        while requested::step(&pool, "a").await? {}
        while requested::progress(&pool, "a").await?["files"] != 0 {
            sleep(Duration::from_millis(25)).await;
        }
        Ok::<_, anyhow::Error>(())
    };
    tokio::select! {
        result = tokio::time::timeout(Duration::from_secs(120),finish) => result??,
        _ = worker => panic!("unlink worker exited"),
    }
    assert_eq!(remaining(&pool).await?, [extra]);
    assert_eq!(std::fs::read_dir(folder.path())?.count(), 1);
    assert_eq!(store.original(&sha256(b"new upload")).await?.unwrap(), "new upload");
    assert_eq!(
        sqlx::query_scalar::<_, i64>("SELECT count(*) FROM purged_papers WHERE files=1")
            .fetch_one(&pool)
            .await?,
        2001
    );
    Ok(())
}

#[tokio::test]
async fn a_failed_removal_does_not_strand_the_rest_or_delete_a_replacement() -> Result<()> {
    let pool = database("requested_busy").await;
    let dir = tempfile::tempdir()?;
    let raw = Arc::new(Folder(dir.path().into()));
    let store = Current(pool.clone(), raw.clone());
    let busy = add(&pool, &store, "busy", "a").await?;
    let other = add(&pool, &store, "other", "a").await?;
    expire(&pool, &[busy, other]).await?;
    sqlx::query("INSERT INTO jobs(kind,key,taken_until) VALUES ('paper','1',now()+interval '1 hour')")
        .execute(&pool)
        .await?;
    let revs: Vec<String> = sqlx::query_scalar("SELECT revision FROM home_papers ORDER BY id")
        .fetch_all(&pool)
        .await?;
    requested::enqueue(&pool, "a", &[busy, other], &revs).await?;
    sqlx::query("UPDATE jobs SET tries=4 WHERE kind='remove'")
        .execute(&pool)
        .await?;
    while requested::step(&pool, "a").await? {}
    assert_eq!(requested::progress(&pool, "a").await?["pending"], 1);
    assert_eq!(remaining(&pool).await?, [busy]);
    assert_eq!(
        sqlx::query_scalar::<_, i32>("SELECT tries FROM jobs WHERE kind='remove'")
            .fetch_one(&pool)
            .await?,
        4
    );
    sqlx::raw_sql(
        "DELETE FROM jobs WHERE kind='paper';
                   UPDATE jobs SET due_at=now() WHERE kind='remove';
                   INSERT INTO purged_papers VALUES (1,current_date,0)",
    )
    .execute(&pool)
    .await?;
    while requested::step(&pool, "a").await? {}
    assert_eq!(requested::progress(&pool, "a").await?["failed"], json!(["1"]));
    assert_eq!(remaining(&pool).await?, [busy]);
    sqlx::query("DELETE FROM purged_papers WHERE filing_id=1")
        .execute(&pool)
        .await?;
    requested::enqueue(&pool, "a", &[busy], &revs[..1]).await?;
    while requested::step(&pool, "a").await? {}
    let replacement = add(&pool, &store, "busy", "a").await?;
    let queue = job_queue::Queue::new(pool.clone());
    let broken = Folder(dir.path().join("missing"));
    let observe = async {
        while requested::progress(&pool, "a").await?["fileError"] != true {
            sleep(Duration::from_millis(10)).await;
        }
        Ok::<_, anyhow::Error>(())
    };
    tokio::select! {
        result = tokio::time::timeout(Duration::from_secs(5),observe) => result??,
        _ = requested::unlinks(&queue,pool.clone(),&broken) => panic!("unlink worker exited"),
    }
    sqlx::query("UPDATE jobs SET due_at=now(),taken_until=NULL WHERE kind='unlink'")
        .execute(&pool)
        .await?;
    tokio::select! {
        result = tokio::time::timeout(Duration::from_secs(5),async {
            while requested::progress(&pool,"a").await?["files"]!=0 {
                sleep(Duration::from_millis(10)).await;
            }
            Ok::<_,anyhow::Error>(())
        }) => result??,
        _ = requested::unlinks(&queue,pool.clone(),raw.as_ref()) => panic!("unlink worker exited"),
    }
    assert_eq!(remaining(&pool).await?, [replacement]);
    assert_eq!(store.original(&sha256(b"busy")).await?.unwrap(), "busy");
    Ok(())
}

#[tokio::test]
async fn crashes_before_commit_after_commit_and_during_unlink_preserve_reuploads() -> Result<()> {
    let pool = database("retention_crash").await;
    let dir = tempfile::tempdir()?;
    let raw = Arc::new(Folder(dir.path().into()));
    let store = Current(pool.clone(), raw.clone());
    let hash = sha256(b"same");
    let first = add(&pool, &store, "same", "home").await?;
    expire(&pool, &[first]).await?;
    let mut tx = pool.begin().await?;
    assert_eq!(retire(&mut tx).await?, [(first, 1)]);
    tx.rollback().await?;
    assert_eq!(remaining(&pool).await?, [first]);
    assert!(raw.original(&hash).await?.is_some());

    let mut tx = pool.begin().await?;
    retire(&mut tx).await?;
    tx.commit().await?;
    assert!(remaining(&pool).await?.is_empty());
    assert!(raw.original(&hash).await?.is_some());
    let second = add(&pool, &store, "same", "home").await?;
    assert_ne!(first, second);
    let mut tx = pool.begin().await?;
    assert!(unlink(&mut tx, raw.as_ref()).await?);
    tx.rollback().await?;
    assert!(raw.original(&hash).await?.is_none());
    purge(&pool, raw.as_ref()).await?;
    assert_eq!(store.original(&hash).await?.unwrap(), "same");
    assert_eq!(remaining(&pool).await?, [second]);
    expire(&pool, &[second]).await?;
    let mut tx = pool.begin().await?;
    retire(&mut tx).await?;
    tx.commit().await?;
    let third = add(&pool, &store, "same", "home").await?;
    purge(&pool, raw.as_ref()).await?;
    assert_eq!(remaining(&pool).await?, [third]);
    assert_eq!(store.original(&hash).await?.unwrap(), "same");
    assert_eq!(std::fs::read_dir(dir.path())?.count(), 1);
    assert_eq!(
        sqlx::query_scalar::<_, i64>("SELECT count(*) FROM purged_papers WHERE files=1")
            .fetch_one(&pool)
            .await?,
        2
    );
    Ok(())
}

#[tokio::test]
async fn paired_receipts_shared_homes_photos_pending_uploads_and_jobs() -> Result<()> {
    let pool = database("retention_shared").await;
    let dir = tempfile::tempdir()?;
    let raw = Arc::new(Folder(dir.path().into()));
    let store = Current(pool.clone(), raw.clone());
    let scan = add(&pool, &store, "scan", "a").await?;
    let digital = add(&pool, &store, "digital", "a").await?;
    let other = add(&pool, &store, "scan", "b").await?;
    let photo = raw.put(Bytes::from_static(b"photo")).await?;
    let extra = raw.put(Bytes::from_static(b"extra")).await?;
    sqlx::raw_sql(
        "INSERT INTO receipt_versions VALUES(1,2);
         INSERT INTO corrections(paper_id,home,field,value) VALUES (1,'a','title','red'),(1,'b','title','blue');
         INSERT INTO jobs(kind,key) VALUES('paper','1'),('long','2'),('arranged','2');
         INSERT INTO uploads(job,home) VALUES ('unfinished','b'),('done','a');
         INSERT INTO upload_parts(job,position,filing_id) VALUES ('done',0,1),('done',1,2);",
    )
    .execute(&pool)
    .await?;
    sqlx::query(
        "INSERT INTO photo_files(filing_id,number,sha256,name,media_type)
        VALUES (1,1,$1,'one','image/jpeg'),(1,2,$2,'two','image/jpeg'),(2,1,$3,'scan','image/jpeg')",
    )
    .bind(&photo)
    .bind(&extra)
    .bind(sha256(b"scan"))
    .execute(&pool)
    .await?;
    sqlx::query("INSERT INTO upload_photos VALUES('unfinished',1,$1,'photo','image/jpeg',5)")
        .bind(&photo)
        .execute(&pool)
        .await?;
    expire(&pool, &[scan]).await?;
    purge(&pool, raw.as_ref()).await?;
    assert_eq!(remaining(&pool).await?, [scan, digital, other]);
    expire(&pool, &[digital]).await?;
    let mut db = pool.acquire().await?;
    let rows = plan(&mut db).await?;
    assert_eq!(unreferenced(&rows).len(), 2);
    purge(&pool, raw.as_ref()).await?;
    assert_eq!(remaining(&pool).await?, [other]);
    assert_eq!(
        sqlx::query_scalar::<_, String>("SELECT value FROM corrections")
            .fetch_all(&pool)
            .await?,
        ["blue"]
    );
    assert_eq!(
        sqlx::query_scalar::<_, String>("SELECT key FROM jobs")
            .fetch_all(&pool)
            .await?,
        ["1"]
    );
    assert_eq!(
        sqlx::query_scalar::<_, String>("SELECT job FROM uploads")
            .fetch_all(&pool)
            .await?,
        ["unfinished"]
    );
    assert!(raw.original(&photo).await?.is_some());
    assert!(raw.original(&extra).await?.is_none());
    assert!(raw.original(&sha256(b"scan")).await?.is_some());
    assert!(raw.original(&sha256(b"digital")).await?.is_none());
    Ok(())
}

#[tokio::test]
async fn a_restored_paper_a_young_deletion_and_a_partial_split_survive() -> Result<()> {
    let pool = database("retention_age").await;
    let dir = tempfile::tempdir()?;
    let raw = Arc::new(Folder(dir.path().into()));
    let store = Current(pool.clone(), raw.clone());
    add(&pool, &store, "source", "a").await?;
    add(&pool, &store, "restored", "a").await?;
    add(&pool, &store, "young", "a").await?;
    sqlx::raw_sql(
        "UPDATE home_papers SET state='superseded' WHERE id=1;
         INSERT INTO home_papers(home,name,media_type) VALUES ('a','left','application/pdf'),('a','right','application/pdf');
         INSERT INTO paper_pages VALUES(1,1,1,1),(1,2,1,2),(4,1,1,1),(5,1,1,2);
         UPDATE home_papers SET state='deleted',deleted_on=current_date-30,deleted_at=now()-interval '719 hours' WHERE id=3"
    ).execute(&pool).await?;
    expire(&pool, &[2, 4]).await?;
    let mut restore = pool.begin().await?;
    sqlx::query("UPDATE home_papers SET state='active' WHERE id=2")
        .execute(&mut *restore)
        .await?;
    let mut purge_tx = pool.begin().await?;
    let mut removal = Box::pin(retire(&mut purge_tx));
    assert!(
        tokio::time::timeout(Duration::from_millis(50), &mut removal)
            .await
            .is_err()
    );
    restore.commit().await?;
    assert_eq!(removal.await?, [(4, 0)]);
    purge_tx.commit().await?;
    assert_eq!(remaining(&pool).await?, [1, 2, 3, 5]);
    assert!(store.original(&sha256(b"source")).await?.is_some());
    expire(&pool, &[5]).await?;
    purge(&pool, raw.as_ref()).await?;
    assert_eq!(remaining(&pool).await?, [2, 3]);
    assert!(store.original(&sha256(b"source")).await?.is_none());
    Ok(())
}

#[tokio::test]
async fn a_corrected_line_survives_a_join_split_and_removal_of_the_other_half() -> Result<()> {
    for again in [false, true] {
        let pool = database(if again { "retention_again" } else { "retention_join" }).await;
        let dir = tempfile::tempdir()?;
        let raw = Arc::new(Folder(dir.path().into()));
        let store = Current(pool.clone(), raw.clone());
        add(&pool, &store, "a", "h").await?;
        add(&pool, &store, "b", "h").await?;
        sqlx::raw_sql(r#"INSERT INTO readings(paper_id,reader,version,total,started_at,finished_at)
            SELECT n,'r','1',1,now(),now() FROM generate_series(1,2) n;
            INSERT INTO pages(reading_id,number,text,layout) SELECT n,1,'x','{}' FROM generate_series(1,2) n;
            UPDATE home_papers SET state='superseded';
            INSERT INTO home_papers(home,name,media_type,state) VALUES
                ('h','J','application/pdf','superseded'),('h','A1','application/pdf','active'),('h','B1','application/pdf','active');
            INSERT INTO paper_pages VALUES(3,1,1,1),(3,2,2,1),(4,1,1,1),(5,1,2,1);
            INSERT INTO taggings(filing_id,tagger,version,made_at) VALUES(3,'t','1',now());
            INSERT INTO bills(tagging_id,currency,unread,sure) VALUES(1,'USD','[]',true);
            INSERT INTO lines(paper_id,place,amount_place)
                SELECT n,'{"page":1}','{"page":1}' FROM generate_series(1,2) n;
            INSERT INTO bill_lines(tagging_id,number,line_id,kind,name,amount,place,amount_place)
                SELECT 1,n,n,'item','x',100,'{"page":1}','{"page":1}' FROM generate_series(1,2) n;
            INSERT INTO decisions(token,filing_id,previous,skipped_before) VALUES('a',3,'p1',false),('b',3,'p2',false);
            INSERT INTO line_corrections(home,line_id,decision,value,printed) VALUES
                ('h',1,'a','USD9.99',1),('h',2,'b','USD9.99',1);"#).execute(&pool).await?;
        if again {
            sqlx::raw_sql(
                "INSERT INTO decisions(token,filing_id,previous,skipped_before) VALUES('c',5,'p3',false);
                INSERT INTO line_corrections(home,line_id,decision,value,printed) VALUES('h',2,'c','USD8.88',1)",
            )
            .execute(&pool)
            .await?;
        }
        expire(&pool, &[4]).await?;
        purge(&pool, raw.as_ref()).await?;
        assert_eq!(remaining(&pool).await?, [2, 5]);
        assert_eq!(
            sqlx::query_scalar::<_, String>("SELECT value FROM visible_bill_lines WHERE filing_id=5 AND corrected")
                .fetch_all(&pool)
                .await?,
            [if again { "USD8.88" } else { "USD9.99" }]
        );
        assert_eq!(
            sqlx::query_scalar::<_, i64>("SELECT line_id FROM bill_lines")
                .fetch_all(&pool)
                .await?,
            [2]
        );
        assert!(store.original(&sha256(b"a")).await?.is_none());
        assert!(store.original(&sha256(b"b")).await?.is_some());
        expire(&pool, &[5]).await?;
        purge(&pool, raw.as_ref()).await?;
        assert!(remaining(&pool).await?.is_empty());
        assert_eq!(std::fs::read_dir(dir.path())?.count(), 0);
    }
    Ok(())
}

#[tokio::test]
async fn simultaneous_upload_holds_the_path_until_the_new_home_is_visible() -> Result<()> {
    let pool = database("retention_upload").await;
    let dir = tempfile::tempdir()?;
    let raw = Arc::new(Folder(dir.path().into()));
    let store = Current(pool.clone(), raw.clone());
    let old = add(&pool, &store, "one", "a").await?;
    expire(&pool, &[old]).await?;
    let mut upload = pool.begin().await?;
    store.put_in(&mut upload, Bytes::from_static(b"one")).await?;
    let run = purge(&pool, raw.as_ref());
    tokio::pin!(run);
    assert!(tokio::time::timeout(Duration::from_millis(50), &mut run).await.is_err());
    sqlx::query("INSERT INTO home_papers(home,paper_id,name,media_type) VALUES ('b',1,'same','application/pdf')")
        .execute(&mut *upload)
        .await?;
    upload.commit().await?;
    run.await?;
    assert_eq!(remaining(&pool).await?, [2]);
    assert!(store.original(&sha256(b"one")).await?.is_some());
    Ok(())
}

#[tokio::test]
async fn cap_stops_the_whole_run_and_a_live_path_cannot_be_unlinked() -> Result<()> {
    let pool = database("retention_cap").await;
    let dir = tempfile::tempdir()?;
    let raw = Arc::new(Folder(dir.path().into()));
    let store = Current(pool.clone(), raw.clone());
    add(&pool, &store, "live", "a").await?;
    sqlx::query("INSERT INTO retired_originals SELECT sha256,0 FROM papers")
        .execute(&pool)
        .await?;
    assert!(purge(&pool, raw.as_ref()).await.is_err());
    assert!(store.original(&sha256(b"live")).await?.is_some());
    sqlx::query("INSERT INTO home_papers(home,name,media_type,state,deleted_on,deleted_at)
        SELECT 'a','old','application/pdf','deleted',current_date-31,now()-interval '31 days' FROM generate_series(1,$1)")
        .bind(LIMIT as i32+1).execute(&pool).await?;
    let error = purge(&pool, raw.as_ref()).await.unwrap_err();
    assert!(error.to_string().contains("Stopped before removal"));
    assert_eq!(remaining(&pool).await?.len(), LIMIT + 2);
    Ok(())
}
