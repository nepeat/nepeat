use crate::{SignedIn, programs, sessions};
use serde_json::Value;
use sqlx::PgConnection;
use std::sync::atomic::Ordering;

impl SignedIn {
    pub fn refused_sign_ins(&self) -> u64 {
        self.door.0.refused.load(Ordering::Relaxed)
    }

    pub async fn hold_admin(&self, db: &mut PgConnection) -> sqlx::Result<bool> {
        if !self.is_admin() {
            return Ok(false);
        }
        sqlx::query_scalar(
            "SELECT EXISTS (SELECT FROM sign_in_sessions s JOIN sign_in_logins l ON s.login_id=l.id
             WHERE s.token_hash=$1 AND s.expires_at>clock_timestamp() AND l.issuer=$2 AND l.address=$3
             FOR SHARE OF s,l)",
        )
        .bind(sessions::hash(&self.token))
        .bind(&self.door.0.settings.issuer)
        .bind(&self.address)
        .fetch_one(db)
        .await
    }

    pub async fn people(&self) -> sqlx::Result<Vec<Value>> {
        if !self.is_admin() {
            return Ok(vec![]);
        }
        let settings = &self.door.0.settings;
        sqlx::query_scalar(
            "SELECT jsonb_build_object('email',email,'admin',email=ANY($3),
               'sessions',ARRAY(SELECT jsonb_build_object(
                    'id',encode(sha256(token_hash),'hex'),'start',signed_in_at,
                    'expires',expires_at,'current',token_hash=$4)
                 FROM sign_in_sessions WHERE login_id=l.id AND expires_at>now() ORDER BY signed_in_at DESC),
               'connections',ARRAY(SELECT jsonb_build_object('id',id::text,'name',name,'used',used_at)
                 FROM sign_in_connections WHERE login_id=l.id AND ended_at IS NULL
                 AND used_at>now()-interval '90 days' ORDER BY used_at DESC))
             FROM unnest($1::text[]) email LEFT JOIN sign_in_logins l ON l.address=email AND l.issuer=$2
             ORDER BY email",
        )
        .bind(&settings.people)
        .bind(&settings.issuer)
        .bind(settings.admins.iter().collect::<Vec<_>>())
        .bind(sessions::hash(&self.token))
        .fetch_all(&self.door.0.pool)
        .await
    }

    pub async fn end_session(&self, db: &mut PgConnection, id: &str) -> sqlx::Result<u64> {
        if !self.is_admin() {
            return Ok(0);
        }
        let settings = &self.door.0.settings;
        let result = sqlx::query(
            "DELETE FROM sign_in_sessions s USING sign_in_logins l
             WHERE s.login_id=l.id AND l.issuer=$1 AND l.address=ANY($2)
               AND encode(sha256(s.token_hash),'hex')=$3 AND s.expires_at>now()",
        )
        .bind(&settings.issuer)
        .bind(&settings.people)
        .bind(id)
        .execute(db)
        .await?;
        Ok(result.rows_affected())
    }

    pub async fn end_connection(&self, db: &mut PgConnection, id: i64) -> sqlx::Result<u64> {
        if !self.is_admin() {
            return Ok(0);
        }
        let settings = &self.door.0.settings;
        let active: bool = sqlx::query_scalar(
            "SELECT EXISTS (SELECT FROM sign_in_connections c JOIN sign_in_logins l ON l.id=c.login_id
             WHERE l.issuer=$1 AND l.address=ANY($2) AND c.id=$3 AND c.ended_at IS NULL FOR UPDATE OF c)",
        )
        .bind(&settings.issuer)
        .bind(&settings.people)
        .bind(id)
        .fetch_one(&mut *db)
        .await?;
        if active {
            programs::finish(db, id).await?;
        }
        Ok(u64::from(active))
    }
}
