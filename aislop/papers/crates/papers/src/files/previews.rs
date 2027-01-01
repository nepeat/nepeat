use super::{Asked, BACKGROUND, Current, Files, JOBS, KEPT, PAGES, PDF_THUMBS, PHOTOS, THUMBS, key, storage};
use crate::reader::{Geometry, Rendered};
use anyhow::Result;
use axum::body::Bytes;
use base64::{Engine, engine::general_purpose::STANDARD};
use sha2::{Digest, Sha256};
use sqlx::PgPool;
use std::time::Duration;
use tokio::time::{Instant, sleep};

impl Asked {
    fn stamp(&self, jpeg: &[u8]) -> [u8; 32] {
        Sha256::new()
            .chain_update(b"papers/thumbnail/1")
            .chain_update(&self.hash)
            .chain_update(self.layout)
            .chain_update(self.grid.as_deref().unwrap_or_default())
            .chain_update(jpeg)
            .finalize()
            .into()
    }

    fn unpack(&self, data: &[u8]) -> Option<Rendered> {
        let (stamp, jpeg) = data.split_at_checked(32)?;
        (jpeg.starts_with(&[0xff, 0xd8]) && self.stamp(jpeg) == stamp).then(|| Rendered {
            image: STANDARD.encode(jpeg),
            other: None,
            geometry: Geometry::Stored,
        })
    }
}

#[derive(sqlx::FromRow)]
struct First {
    id: i64,
    sha256: String,
    version: String,
}

impl Current {
    pub(super) async fn load_preview(&self, asked: &Asked) -> Result<Option<Rendered>> {
        let generation = sqlx::query_scalar("SELECT generation FROM original_paths WHERE sha256=$1")
            .bind(&asked.hash)
            .fetch_optional(&self.0)
            .await?;
        let bytes = self.1.preview(&key(&asked.hash, generation.unwrap_or(0))).await?;
        Ok(bytes.and_then(|data| asked.unpack(&data)))
    }

    async fn save(&self, asked: &Asked, jpeg: &[u8]) -> Result<()> {
        let mut tx = self.0.begin().await?;
        let generation: Option<i64> = sqlx::query_scalar(
            "SELECT coalesce(o.generation,0) FROM papers p LEFT JOIN original_paths o USING (sha256)
             WHERE p.sha256=$1 FOR KEY SHARE OF p",
        )
        .bind(&asked.hash)
        .fetch_optional(&mut *tx)
        .await?;
        if let Some(generation) = generation {
            let bytes = Bytes::from([asked.stamp(jpeg).as_slice(), jpeg].concat());
            self.1.save_preview(&key(&asked.hash, generation), bytes).await?;
        }
        tx.commit().await?;
        Ok(())
    }

    async fn prepare(&self, first: &First) -> Result<()> {
        let asked = Asked::new(&first.sha256, 1, true, false, &first.version);
        if self.load_preview(&asked).await?.is_some() {
            return Ok(());
        }
        let cached = KEPT.lock().unwrap_or_else(|e| e.into_inner()).get(&asked);
        let drawing = match cached {
            Some(drawing) => drawing,
            None => {
                let _slot = JOBS.acquire().await?;
                let Some(file) = self.original(&first.sha256).await? else {
                    return Ok(());
                };
                self.draw(&asked, file).await?
            }
        };
        self.save(&asked, &STANDARD.decode(drawing.image)?).await
    }

    async fn batch(&self, after: i64, before: i64) -> Result<Vec<First>> {
        let order = if before == i64::MAX { "ASC" } else { "DESC" };
        let sql = format!(
            "SELECT r.id,f.sha256,coalesce(p.layout->>'scan',r.version) AS version
             FROM readings r JOIN papers f ON f.id=r.paper_id
             JOIN pages p ON p.reading_id=r.id AND p.number=1
             WHERE r.id>$1 AND r.id<$2 AND NOT r.abandoned
             AND r.id=(SELECT id FROM source_readings WHERE paper_id=r.paper_id)
             ORDER BY r.id {order} LIMIT 16"
        );
        Ok(sqlx::query_as(sqlx::AssertSqlSafe(sql))
            .bind(after)
            .bind(before)
            .fetch_all(&self.0)
            .await?)
    }

    async fn sweep(&self) -> Result<()> {
        let mut newest: i64 = sqlx::query_scalar("SELECT coalesce(max(id),0) FROM readings")
            .fetch_one(&self.0)
            .await?;
        let mut before = newest + 1;
        let start = Instant::now();
        while start.elapsed() < Duration::from_secs(6 * 3600) {
            let mut batch = self.batch(newest, i64::MAX).await?;
            if let Some(last) = batch.last() {
                newest = last.id;
            } else if before > 0 {
                batch = self.batch(0, before).await?;
                before = batch.last().map_or(0, |row| row.id);
            }
            if batch.is_empty() {
                sleep(Duration::from_secs(3)).await;
            }
            for row in batch {
                sleep(Duration::from_millis(150)).await;
                while PAGES.available_permits() < 2
                    || PHOTOS.available_permits() == 0
                    || PDF_THUMBS.available_permits() < 2
                    || THUMBS.available_permits() == 0
                {
                    sleep(Duration::from_millis(500)).await;
                }
                if self.prepare(&row).await.is_err() {
                    sleep(Duration::from_secs(1)).await;
                }
            }
        }
        Ok(())
    }
}

pub(crate) async fn warm(pool: PgPool) {
    let Ok(store) = storage() else { return };
    let files = Current(pool, store);
    loop {
        if BACKGROUND.scope((), files.sweep()).await.is_err() {
            sleep(Duration::from_secs(30)).await;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        api::tests::database,
        files::{Bucket, Folder, sha256},
    };
    use std::sync::Arc;

    #[tokio::test]
    async fn saved_thumbnail_requires_the_same_layout_and_generation_and_intact_pixels() -> Result<()> {
        let pool = database("previews").await;
        let dir = tempfile::tempdir()?;
        let hash = sha256(b"synthetic source");
        let id: i64 = sqlx::query_scalar("INSERT INTO papers(sha256) VALUES ($1) RETURNING id")
            .bind(&hash)
            .fetch_one(&pool)
            .await?;
        sqlx::query(
            "INSERT INTO readings(paper_id,reader,version,total,started_at) VALUES ($1,'pp-ocrv6-small','5',2,now())",
        )
        .bind(id)
        .execute(&pool)
        .await?;
        sqlx::query("INSERT INTO pages(reading_id,number,text,layout) SELECT id,1,'','{\"scan\":\"5:upright\"}'::jsonb FROM readings")
            .execute(&pool).await?;
        let stores: [Arc<dyn Files>; 2] = [
            Arc::new(Folder(dir.path().into())),
            Arc::new(Bucket(Arc::new(object_store::memory::InMemory::new()))),
        ];
        let jpeg = b"\xff\xd8invented\xff\xd9";
        for store in stores {
            let files = Current(pool.clone(), store.clone());
            let rows = files.batch(0, i64::MAX).await?;
            assert_eq!(rows.len(), 1);
            let first = &rows[0];
            assert_eq!(first.sha256, hash);
            assert_eq!(first.version, "5:upright");
            let asked = Asked::new(&hash, 1, true, false, &first.version);
            files.save(&asked, jpeg).await?;
            files.prepare(first).await?;
            assert_eq!(files.picture(&hash, 1, true, &first.version).await?, jpeg.as_slice());
            assert!(files.picture(&hash, 1, true, "5:turned").await.is_err());
            assert!(files.picture(&hash, 2, true, &first.version).await.is_err());
            assert!(files.picture(&hash, 1, false, &first.version).await.is_err());
            assert!(files.layout(&hash, 1, true, true, "1").await.is_err());
            let mut damaged = store.preview(&hash).await?.unwrap().to_vec();
            damaged[35] ^= 1;
            store.save_preview(&hash, damaged.into()).await?;
            assert!(files.load_preview(&asked).await?.is_none());
            sqlx::query("INSERT INTO original_paths(sha256,generation) VALUES ($1,9)")
                .bind(&hash)
                .execute(&pool)
                .await?;
            files.save(&asked, jpeg).await?;
            store.unlink(&hash).await?;
            assert!(store.preview(&hash).await?.is_none());
            assert!(files.load_preview(&asked).await?.is_some());
            store.unlink(&key(&hash, 9)).await?;
            assert!(files.load_preview(&asked).await?.is_none());
            sqlx::query("DELETE FROM original_paths").execute(&pool).await?;
        }
        sqlx::raw_sql("DELETE FROM pages; DELETE FROM readings; DELETE FROM papers")
            .execute(&pool)
            .await?;
        let files = Current(pool.clone(), Arc::new(Folder(dir.path().into())));
        files.save(&Asked::new(&hash, 1, true, false, "1"), jpeg).await?;
        assert!(files.1.preview(&hash).await?.is_none());
        Ok(())
    }
}
