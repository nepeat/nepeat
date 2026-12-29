use crate::{
    Settings,
    attempt::{self, Attempt, now},
};
use openidconnect::{
    AuthType, AuthorizationCode, ClaimsVerificationError, ClientId, ClientSecret, CsrfToken, EndpointMaybeSet,
    EndpointNotSet, EndpointSet, IssuerUrl, Nonce, PkceCodeChallenge, PkceCodeVerifier, RedirectUrl, RequestTokenError,
    Scope, SignatureVerificationError, TokenResponse,
    core::{CoreAuthPrompt, CoreAuthenticationFlow, CoreClient, CoreProviderMetadata},
};
use std::time::{Duration, Instant};
use tokio::sync::Mutex;

/// Providers change their keys now and then.
const KNOWN_FOR: Duration = Duration::from_secs(60 * 60);
const ANSWERS_WITHIN: Duration = Duration::from_secs(10);

type Client =
    CoreClient<EndpointSet, EndpointNotSet, EndpointNotSet, EndpointNotSet, EndpointMaybeSet, EndpointMaybeSet>;

pub(crate) struct Provider {
    pub name: String,
    issuer: String,
    redirect: String,
    client_id: ClientId,
    client_secret: ClientSecret,
    http: reqwest::Client,
    known: Mutex<Option<(Instant, CoreProviderMetadata)>>,
}

pub(crate) struct Identity {
    pub subject: String,
    /// Only when the provider says that it is verified.
    pub email: Option<String>,
}

#[derive(Debug)]
pub(crate) enum Failure {
    Unanswered,
    Invalid,
}

impl Provider {
    pub fn new(settings: &Settings) -> Self {
        let http = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(ANSWERS_WITHIN);
        Self {
            name: settings.provider.clone(),
            issuer: settings.issuer.clone(),
            redirect: format!("{}/auth/callback", settings.origin),
            client_id: ClientId::new(settings.client_id.clone()),
            client_secret: ClientSecret::new(settings.client_secret.clone()),
            http: http.build().expect("a client for https"),
            known: Mutex::default(),
        }
    }

    async fn client(&self, is_outdated: bool) -> Result<Client, Failure> {
        let mut known = self.known.lock().await;
        let metadata = match &*known {
            Some((since, metadata)) if !is_outdated && since.elapsed() < KNOWN_FOR => metadata.clone(),
            _ => {
                let issuer = IssuerUrl::new(self.issuer.clone()).map_err(|_| Failure::Unanswered)?;
                let found = CoreProviderMetadata::discover_async(issuer, &self.http).await;
                let metadata = found.map_err(|_| Failure::Unanswered)?;
                known.insert((Instant::now(), metadata)).1.clone()
            }
        };
        let redirect = RedirectUrl::new(self.redirect.clone()).map_err(|_| Failure::Unanswered)?;
        Ok(
            CoreClient::from_provider_metadata(metadata, self.client_id.clone(), Some(self.client_secret.clone()))
                .set_auth_type(AuthType::RequestBody)
                .set_redirect_uri(redirect),
        )
    }

    /// Where to send somebody who wants to sign in, and what to remember until they are back.
    pub async fn begin(&self, to: String) -> Result<(String, Attempt), Failure> {
        let client = self.client(false).await?;
        let (challenge, verifier) = PkceCodeChallenge::new_random_sha256();
        let (target, state, nonce) = client
            .authorize_url(
                CoreAuthenticationFlow::AuthorizationCode,
                || CsrfToken::new_random_len(32),
                || Nonce::new_random_len(32),
            )
            .add_scope(Scope::new("email".into()))
            .add_prompt(CoreAuthPrompt::SelectAccount)
            .set_pkce_challenge(challenge)
            .url();
        let attempt = Attempt {
            state: state.into_secret(),
            nonce: nonce.secret().clone(),
            verifier: verifier.into_secret(),
            to,
            until: now() + attempt::SECONDS,
        };
        Ok((target.into(), attempt))
    }

    pub async fn finish(
        &self,
        attempt: &Attempt,
        code: Option<String>,
        issuer: Option<String>,
    ) -> Result<Identity, Failure> {
        let code = code.ok_or(Failure::Invalid)?;
        if issuer.is_some_and(|issuer| issuer != self.issuer) {
            return Err(Failure::Invalid);
        }
        let client = self.client(false).await?;
        let tokens = client
            .exchange_code(AuthorizationCode::new(code))
            .map_err(|_| Failure::Unanswered)?
            .set_pkce_verifier(PkceCodeVerifier::new(attempt.verifier.clone()))
            .request_async(&self.http)
            .await
            .map_err(|error| match error {
                RequestTokenError::Request(_) => Failure::Unanswered,
                _ => Failure::Invalid,
            })?;
        let token = tokens.id_token().ok_or(Failure::Invalid)?;
        let nonce = Nonce::new(attempt.nonce.clone());
        let newer;
        let claims = match token.claims(&client.id_token_verifier(), &nonce) {
            Err(ClaimsVerificationError::SignatureVerification(SignatureVerificationError::NoMatchingKey)) => {
                newer = self.client(true).await?;
                token.claims(&newer.id_token_verifier(), &nonce)
            }
            claims => claims,
        }
        .map_err(|_| Failure::Invalid)?;
        Ok(Identity {
            subject: claims.subject().to_string(),
            email: claims
                .email()
                .filter(|_| claims.email_verified() == Some(true))
                .map(|email| email.to_string()),
        })
    }
}
