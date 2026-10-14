import {
  Injectable,
  UnauthorizedException,
  ConflictException,
  Inject,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import * as bcrypt from 'bcrypt';
import { createHash, randomUUID, timingSafeEqual } from 'crypto';
import * as admin from 'firebase-admin';
import { User, UserDocument, AuthProvider } from '../user/schemas/user.schema';
import { Profile, ProfileDocument } from '../profile/schemas/profile.schema';
import {
  PhoneLoginDto,
  GoogleLoginDto,
  AppleLoginDto,
  RefreshTokenDto,
  EmailLoginDto,
  RegisterEmailDto,
} from './dto/auth.dto';
import { FIREBASE_ADMIN } from '../../common/config/firebase.module';
import { AuthResult, AuthTokens, JwtPayload } from '../../common/types/auth.types';
import { assertAccountUsable } from '../../common/utils/account-status';

@Injectable()
export class AuthService {
  constructor(
    @InjectModel(User.name) private userModel: Model<UserDocument>,
    @InjectModel(Profile.name) private profileModel: Model<ProfileDocument>,
    @Inject(FIREBASE_ADMIN) private firebaseAdmin: typeof admin,
    private jwtService: JwtService,
    private configService: ConfigService,
  ) {}

  // ── Phone / Firebase OTP ──────────────────────────────────────────────
  async loginWithPhone(dto: PhoneLoginDto): Promise<AuthResult> {
    const decoded = await this.verifyFirebaseToken(dto.idToken);

    if (!decoded.phone_number || decoded.phone_number !== dto.phone) {
      throw new UnauthorizedException('Phone number mismatch');
    }

    let user = await this.userModel.findOne({ phone: dto.phone });
    let isNew = false;

    if (!user) {
      user = await this.userModel.create({
        phone: dto.phone,
        firebaseUid: decoded.uid,
        authProvider: AuthProvider.PHONE,
        isVerified: true,
      });
      await this.profileModel.create({ userId: user._id });
      isNew = true;
    } else if (!user.firebaseUid) {
      user.firebaseUid = decoded.uid;
      await user.save();
    }

    return this.issueSession(user, isNew);
  }

  // ── Google (via Firebase) ─────────────────────────────────────────────
  async loginWithGoogle(dto: GoogleLoginDto): Promise<AuthResult> {
    const decoded = await this.verifyFirebaseToken(dto.idToken);

    // Only accept tokens minted by Google sign-in with a verified email; otherwise any
    // Firebase account (e.g. unverified email/password) could claim someone else's email.
    if (decoded.firebase?.sign_in_provider !== 'google.com') {
      throw new UnauthorizedException('Token was not issued by Google sign-in');
    }
    if (!decoded.email || decoded.email_verified !== true) {
      throw new UnauthorizedException('Google account email is not verified');
    }
    const email = decoded.email.toLowerCase();

    let user = await this.userModel.findOne({ firebaseUid: decoded.uid });
    if (!user) {
      user = await this.userModel.findOne({ email });
      if (user && user.firebaseUid && user.firebaseUid !== decoded.uid) {
        throw new UnauthorizedException('Email is linked to a different sign-in account');
      }
      if (user && !user.firebaseUid) {
        user.firebaseUid = decoded.uid;
        await user.save();
      }
    }

    let isNew = false;
    if (!user) {
      user = await this.userModel.create({
        email,
        firebaseUid: decoded.uid,
        authProvider: AuthProvider.GOOGLE,
        isVerified: true,
      });
      await this.profileModel.create({ userId: user._id });
      isNew = true;
    }

    return this.issueSession(user, isNew);
  }

  // ── Apple (via Firebase) ──────────────────────────────────────────────
  async loginWithApple(dto: AppleLoginDto): Promise<AuthResult> {
    const decoded = await this.verifyFirebaseToken(dto.idToken);

    if (decoded.firebase?.sign_in_provider !== 'apple.com') {
      throw new UnauthorizedException('Token was not issued by Apple sign-in');
    }

    // Identity comes only from the verified token — never from the request body.
    const verifiedEmail =
      decoded.email && decoded.email_verified === true ? decoded.email.toLowerCase() : undefined;

    let user = await this.userModel.findOne({ firebaseUid: decoded.uid });
    if (!user && verifiedEmail) {
      user = await this.userModel.findOne({ email: verifiedEmail });
      if (user && user.firebaseUid && user.firebaseUid !== decoded.uid) {
        throw new UnauthorizedException('Email is linked to a different sign-in account');
      }
      if (user && !user.firebaseUid) {
        user.firebaseUid = decoded.uid;
        await user.save();
      }
    }

    let isNew = false;
    if (!user) {
      user = await this.userModel.create({
        email: verifiedEmail,
        firebaseUid: decoded.uid,
        authProvider: AuthProvider.APPLE,
        isVerified: true,
      });
      await this.profileModel.create({ userId: user._id });
      isNew = true;
    }

    return this.issueSession(user, isNew);
  }

  // ── Email / Password ──────────────────────────────────────────────────
  async register(dto: RegisterEmailDto): Promise<AuthResult> {
    const email = dto.email.toLowerCase();
    const existing = await this.userModel.findOne({ email });
    if (existing) throw new ConflictException('Email already registered');

    const hashed = await bcrypt.hash(dto.password, 12);
    const user = await this.userModel.create({
      email,
      password: hashed,
      authProvider: AuthProvider.EMAIL,
    });
    await this.profileModel.create({ userId: user._id });

    return this.issueSession(user, true);
  }

  async loginWithEmail(dto: EmailLoginDto): Promise<AuthResult> {
    const user = await this.userModel
      .findOne({ email: dto.email.toLowerCase() })
      .select('+password');
    if (!user || !user.password) throw new UnauthorizedException('Invalid credentials');

    const valid = await bcrypt.compare(dto.password, user.password);
    if (!valid) throw new UnauthorizedException('Invalid credentials');

    return this.issueSession(user, false);
  }

  // ── Refresh Token (single-use rotation) ───────────────────────────────
  async refreshTokens(dto: RefreshTokenDto): Promise<AuthResult> {
    let payload: JwtPayload;
    try {
      payload = this.jwtService.verify(dto.refreshToken, {
        secret: this.configService.get<string>('JWT_REFRESH_SECRET'),
      });
    } catch {
      throw new UnauthorizedException('Invalid refresh token');
    }

    const user = await this.userModel.findById(payload.sub).select('+refreshToken');
    if (!user?.refreshToken) throw new UnauthorizedException('Refresh token revoked');
    if (!(await this.refreshTokenMatches(dto.refreshToken, user.refreshToken))) {
      throw new UnauthorizedException('Refresh token mismatch');
    }

    return this.issueSession(user, false);
  }

  // ── Logout ────────────────────────────────────────────────────────────
  async logout(userId: string): Promise<void> {
    await this.userModel.findByIdAndUpdate(userId, { $unset: { refreshToken: 1, fcmToken: 1 } });
  }

  // ── Update FCM Token ──────────────────────────────────────────────────
  async updateFcmToken(userId: string, fcmToken: string): Promise<void> {
    await this.userModel.findByIdAndUpdate(userId, { fcmToken });
  }

  // ── Helpers ───────────────────────────────────────────────────────────
  private async verifyFirebaseToken(idToken: string): Promise<admin.auth.DecodedIdToken> {
    try {
      return await this.firebaseAdmin.auth().verifyIdToken(idToken);
    } catch {
      throw new UnauthorizedException('Firebase token invalid');
    }
  }

  /** Checks the account can sign in, rotates tokens and returns the session payload. */
  private async issueSession(user: UserDocument, isNew: boolean): Promise<AuthResult> {
    assertAccountUsable(user);

    const userId = user._id.toString();
    const tokens = await this.generateTokens(userId, user.email || user.phone);
    await this.userModel.findByIdAndUpdate(userId, {
      refreshToken: this.hashRefreshToken(tokens.refreshToken),
    });

    const profile = await this.profileModel.findOne({ userId: user._id }).select('isOnboarded').lean();

    return {
      tokens,
      isNew,
      user: {
        id: userId,
        email: user.email ?? null,
        phone: user.phone ?? null,
        isAdmin: user.isAdmin ?? false,
        isOnboarded: profile?.isOnboarded ?? false,
      },
    };
  }

  private async generateTokens(userId: string, identifier?: string): Promise<AuthTokens> {
    const base: JwtPayload = { sub: userId };
    if (identifier?.includes('@')) base.email = identifier;
    else if (identifier) base.phone = identifier;

    const [accessToken, refreshToken] = await Promise.all([
      this.jwtService.signAsync(
        { ...base, jti: randomUUID() },
        {
          secret: this.configService.get<string>('JWT_SECRET'),
          expiresIn: this.configService.get<string>('JWT_EXPIRES_IN', '7d'),
        },
      ),
      this.jwtService.signAsync(
        { ...base, jti: randomUUID() },
        {
          secret: this.configService.get<string>('JWT_REFRESH_SECRET'),
          expiresIn: this.configService.get<string>('JWT_REFRESH_EXPIRES_IN', '30d'),
        },
      ),
    ]);

    return { accessToken, refreshToken };
  }

  // SHA-256 over the whole token. (bcrypt only reads the first 72 bytes, which for a JWT is
  // just the header + part of `sub` — every refresh token of a user would compare equal.)
  private hashRefreshToken(token: string): string {
    return createHash('sha256').update(token).digest('hex');
  }

  private async refreshTokenMatches(token: string, storedHash: string): Promise<boolean> {
    // Sessions issued before the SHA-256 switch hold a bcrypt hash: accept it once — the
    // rotation that follows replaces it — so existing users aren't all logged out.
    if (storedHash.startsWith('$2')) return bcrypt.compare(token, storedHash);
    const a = Buffer.from(this.hashRefreshToken(token), 'hex');
    const b = Buffer.from(storedHash, 'hex');
    return a.length === b.length && timingSafeEqual(a, b);
  }
}
