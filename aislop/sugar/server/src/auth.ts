import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import * as oidc from 'openid-client';
import type { SugarStorage, User, UserRole } from './store.js';

export const TOKEN_PREFIX = 'sgr_';
export const TOKEN_BYTES = 32;
export const SESSION_COOKIE = 'sugar_session';
export const ATTEMPT_COOKIE = 'sugar_oidc_attempt';
export const SESSION_TTL_SECONDS = 30 * 24 * 60 * 60;
export const ATTEMPT_TTL_SECONDS = 10 * 60;
export const DEVICE_TOKEN_DAYS_DEFAULT = 90;
export const DEVICE_TOKEN_DAYS_MAX = 365;

export interface OidcSettings {
  issuer: string;
  clientId: string;
  clientSecret: string;
  publicUrl: string;
  /** Treat the provider's email as verified even when it says `email_verified: false` (Authentik does). */
  trustEmails?: boolean;
  /** Email addresses seeded into the allowlist on startup (like binventory's FIRST_USER_EMAILS). */
  allowedEmails: string[];
  /** Display name of the first admin (like binventory's FIRST_USER). Defaults to the email's local part. */
  firstUserName?: string;
  /** Lifetime in days of the device credential issued by a device sign-in (default 90, capped at 365). */
  deviceTokenDays?: number;
}

export interface AuthOptions {
  store: SugarStorage;
  /** Legacy household token, kept working for the bootstrap user. */
  legacyToken?: string;
  oidc?: OidcSettings;
  now: () => number;
  fetch?: typeof fetch;
  log?: (message: string) => void;
}

export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export function generateToken(): string {
  return `${TOKEN_PREFIX}${randomBytes(TOKEN_BYTES).toString('base64url')}`;
}

export function bearerToken(header: string | undefined): string | null {
  if (!header) return null;
  const match = /^bearer[ \t]+(.+)$/i.exec(header.trim());
  return match ? match[1]! : null;
}

export function tokensEqual(a: string, b: string): boolean {
  return timingSafeEqual(createHash('sha256').update(a).digest(), createHash('sha256').update(b).digest());
}

export const normalizeEmail = (email: string) => email.trim().toLowerCase();

export class AuthError extends Error {
  constructor(
    readonly status: 400 | 401 | 403 | 404 | 409 | 502,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export class Auth {
  private readonly store: SugarStorage;
  private readonly legacyToken: string | undefined;
  private readonly oidc: OidcSettings | undefined;
  private readonly now: () => number;
  private readonly doFetch: typeof fetch;
  private readonly log: (message: string) => void;
  private configuration: Promise<oidc.Configuration> | null = null;
  private configurationUntil = 0;

  constructor(options: AuthOptions) {
    this.store = options.store;
    this.legacyToken = options.legacyToken?.trim() || undefined;
    this.oidc = options.oidc;
    this.now = options.now;
    this.doFetch = options.fetch ?? fetch;
    this.log = options.log ?? ((message: string) => console.warn(message));
    if (this.oidc) {
      let hasAny = this.store.listAllowedEmails().length > 0;
      for (const email of this.oidc.allowedEmails) {
        if (!this.store.getAllowedEmail(email)) {
          this.store.addAllowedEmail(email, hasAny ? 'member' : 'admin', this.now());
          hasAny = true;
        }
      }
    }
  }

  get oidcEnabled(): boolean {
    return this.oidc !== undefined;
  }

  get publicUrl(): string {
    return this.oidc?.publicUrl.replace(/\/+$/, '') ?? '';
  }

  /** Resolves a bearer credential: the legacy household token (scripts) or a device credential from device sign-in. */
  authenticate(header: string | undefined): { user: User; kind: 'legacy' | 'device'; tokenId?: string } | null {
    const raw = bearerToken(header);
    if (!raw) return null;
    if (this.legacyToken && tokensEqual(raw, this.legacyToken)) {
      const user = this.store.ensureBootstrapUser(this.now());
      return { user, kind: 'legacy' };
    }
    if (!raw.startsWith(TOKEN_PREFIX)) return null;
    const found = this.store.findDeviceTokenByHash(hashToken(raw), this.now());
    if (!found) return null;
    this.store.touchDeviceToken(found.token.id, this.now());
    return { user: found.user, kind: 'device', tokenId: found.token.id };
  }

  /** Resolves a signed-in web session cookie. */
  authenticateSession(sessionId: string | undefined): { user: User; sessionId: string; csrf: string } | null {
    if (!sessionId) return null;
    const found = this.store.getSession(sessionId, this.now());
    if (!found) return null;
    return { user: found.user, sessionId: found.session.id, csrf: found.session.csrf };
  }

  /** Whether this OIDC identity may sign in and what role it gets. */
  private admit(identity: { subject: string; email: string; verified: boolean }): User {
    if (!this.oidc) throw new AuthError(502, 'oidc_disabled', 'OIDC sign-in is not configured');
    const issuer = this.oidc.issuer;
    const existing = this.store.getUserByOidc(issuer, identity.subject);
    if (existing) {
      this.store.touchUser(existing.id, this.now());
      return existing;
    }
    const email = normalizeEmail(identity.email);
    if (!email) throw new AuthError(403, 'not_allowed', 'Your sign-in provider did not share an email address');
    if (!identity.verified && !this.oidc.trustEmails) {
      throw new AuthError(403, 'unverified_email', 'Your sign-in provider has not verified this email address');
    }
    const allowed = this.store.getAllowedEmail(email);
    if (!allowed) throw new AuthError(403, 'not_allowed', 'This account is not allowed to sign in');

    // The household bootstrap user has no OIDC identity yet: the first admitted admin claims it,
    // keeping all migrated sensors and readings.
    const bootstrap = this.store.getUser('household');
    if (bootstrap && bootstrap.issuer === null && this.store.countOidcUsers() === 0) {
      const name = this.oidc.firstUserName?.trim() || email.split('@')[0] || email;
      const claimed = this.store.claimBootstrapUser(issuer, identity.subject, email, name, this.now());
      if (claimed) return claimed;
    }

    const created = this.store.createUser(
      {
        id: `u_${randomUUID()}`,
        email,
        name: email.split('@')[0] ?? email,
        role: allowed.role,
        issuer,
        subject: identity.subject,
      },
      this.now(),
    );
    if (!created) throw new AuthError(409, 'email_taken', 'This email address belongs to another account');
    return created;
  }

  private async configure(): Promise<oidc.Configuration> {
    if (!this.oidc) throw new AuthError(502, 'oidc_disabled', 'OIDC sign-in is not configured');
    if (this.configuration && Date.now() < this.configurationUntil) return this.configuration;
    const settings = this.oidc;
    const issuer = new URL(settings.issuer);
    const insecure = issuer.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(issuer.hostname);
    const found = oidc.discovery(issuer, settings.clientId, settings.clientSecret, undefined, {
      ...(insecure ? { execute: [oidc.allowInsecureRequests] } : {}),
      [oidc.customFetch]: this.doFetch,
    });
    this.configuration = found;
    this.configurationUntil = Date.now() + 60 * 60 * 1000;
    found.catch(() => {
      if (this.configuration === found) this.configuration = null;
    });
    return found;
  }

  async beginLogin(): Promise<{ url: string; state: string; nonce: string; verifier: string; expiresAt: number }> {
    const configuration = await this.configurationOrFail();
    const state = oidc.randomState();
    const nonce = oidc.randomNonce();
    const verifier = oidc.randomPKCECodeVerifier();
    const url = oidc.buildAuthorizationUrl(configuration, {
      redirect_uri: `${this.publicUrl}/auth/callback`,
      scope: 'openid email profile',
      state,
      nonce,
      code_challenge: await oidc.calculatePKCECodeChallenge(verifier),
      code_challenge_method: 'S256',
    });
    return { url: url.href, state, nonce, verifier, expiresAt: this.now() + ATTEMPT_TTL_SECONDS };
  }

  async completeLogin(params: { currentUrl: string; state: string; nonce: string; verifier: string }): Promise<{ user: User; sessionId: string; csrf: string }> {
    const configuration = await this.configurationOrFail();
    let tokens: Awaited<ReturnType<typeof oidc.authorizationCodeGrant>>;
    try {
      tokens = await oidc.authorizationCodeGrant(configuration, new URL(params.currentUrl), {
        pkceCodeVerifier: params.verifier,
        expectedState: params.state,
        expectedNonce: params.nonce,
        idTokenExpected: true,
      });
    } catch (error) {
      this.log(`OIDC code exchange failed: ${error instanceof Error ? error.message : String(error)}`);
      throw new AuthError(401, 'oidc_failed', 'Sign-in failed. Please try again.');
    }
    const claims = tokens.claims();
    if (!claims?.sub) throw new AuthError(401, 'oidc_failed', 'The sign-in provider returned no subject');
    const user = this.admit({
      subject: claims.sub,
      email: typeof claims['email'] === 'string' ? claims['email'] : '',
      verified: this.oidc?.trustEmails === true || claims['email_verified'] === true,
    });
    return this.createSession(user.id);
  }

  createSession(userId: string): { user: User; sessionId: string; csrf: string } {
    const user = this.store.getUser(userId);
    if (!user) throw new AuthError(404, 'not_found', 'user not found');
    const now = this.now();
    const sessionId = randomBytes(32).toString('base64url');
    const csrf = randomBytes(24).toString('base64url');
    this.store.createSession({ id: sessionId, userId, csrf, createdAt: now, expiresAt: now + SESSION_TTL_SECONDS });
    return { user, sessionId, csrf };
  }

  /** Lifetime in days of the device credential issued by a device sign-in: bounded, env-tunable, never null. */
  get deviceTokenDays(): number {
    const configured = this.oidc?.deviceTokenDays;
    if (configured === undefined || !Number.isFinite(configured) || configured < 1) return DEVICE_TOKEN_DAYS_DEFAULT;
    return Math.min(DEVICE_TOKEN_DAYS_MAX, Math.floor(configured));
  }

  private async configurationOrFail(): Promise<oidc.Configuration> {
    try {
      return await this.configure();
    } catch (error) {
      if (error instanceof AuthError) throw error;
      this.log(`OIDC discovery failed: ${error instanceof Error ? error.message : String(error)}`);
      throw new AuthError(502, 'oidc_unavailable', 'The sign-in provider could not be reached');
    }
  }

  /**
   * Starts an OAuth 2.0 device authorization for the iOS app. The app polls `pollDevice` until
   * the person approves in their browser; the server then asks that person to confirm the named
   * device on the Sugar origin before a freshly minted device credential (the app's bearer token) is issued.
   */
  async beginDevice(): Promise<{
    deviceCode: string;
    userCode: string;
    verificationUri: string;
    verificationUriComplete: string | null;
    expiresIn: number;
    interval: number;
  }> {
    const configuration = await this.configurationOrFail();
    try {
      const response = await oidc.initiateDeviceAuthorization(configuration, { scope: 'openid email profile' });
      return {
        deviceCode: response.device_code,
        userCode: response.user_code,
        verificationUri: response.verification_uri,
        verificationUriComplete: response.verification_uri_complete ?? null,
        expiresIn: response.expires_in,
        interval: response.interval ?? 5,
      };
    } catch (error) {
      this.log(`OIDC device authorization failed: ${error instanceof Error ? error.message : String(error)}`);
      throw new AuthError(502, 'oidc_unavailable', 'The sign-in provider did not start a device sign-in');
    }
  }

  async pollDevice(deviceCode: string): Promise<{ status: 'pending' | 'slow_down' | 'expired' | 'denied' | 'error' | 'ok'; user?: User; error?: string }> {
    const configuration = await this.configurationOrFail();
    let tokens: Awaited<ReturnType<typeof oidc.genericGrantRequest>>;
    try {
      tokens = await oidc.genericGrantRequest(configuration, 'urn:ietf:params:oauth:grant-type:device_code', {
        device_code: deviceCode,
      });
    } catch (error) {
      const code = (error as { error?: string }).error;
      if (code === 'authorization_pending') return { status: 'pending' };
      if (code === 'slow_down') return { status: 'slow_down' };
      if (code === 'expired_token') return { status: 'expired' };
      if (code === 'access_denied') return { status: 'denied' };
      return { status: 'error', error: error instanceof Error ? error.message : String(error) };
    }
    const claims = tokens.claims();
    let subject = claims?.sub;
    let email = typeof claims?.['email'] === 'string' ? (claims['email'] as string) : '';
    let verified = this.oidc?.trustEmails === true || claims?.['email_verified'] === true;
    if (!subject) {
      const metadata = configuration.serverMetadata();
      if (!metadata.userinfo_endpoint || !tokens.access_token) {
        return { status: 'error', error: 'the sign-in provider returned no ID token or userinfo endpoint' };
      }
      try {
        const about = await oidc.fetchUserInfo(configuration, tokens.access_token, oidc.skipSubjectCheck);
        subject = about.sub;
        email = typeof about['email'] === 'string' ? about['email'] : '';
        verified = this.oidc?.trustEmails === true || about['email_verified'] === true;
      } catch (error) {
        return { status: 'error', error: error instanceof Error ? error.message : String(error) };
      }
    }
    if (!subject) return { status: 'error', error: 'the sign-in provider returned no subject' };
    try {
      return { status: 'ok', user: this.admit({ subject, email, verified }) };
    } catch (error) {
      if (error instanceof AuthError) return { status: 'denied', error: error.message };
      return { status: 'error', error: error instanceof Error ? error.message : String(error) };
    }
  }

  addAllowed(email: string, role: UserRole): void {
    if (!email.includes('@')) throw new AuthError(400, 'invalid_request', 'email must be an email address');
    const added = this.store.addAllowedEmail(normalizeEmail(email), role, this.now());
    if (!added) throw new AuthError(409, 'exists', 'that email is already allowed');
  }

  removeAllowed(email: string): boolean {
    return this.store.removeAllowedEmail(email);
  }
}
