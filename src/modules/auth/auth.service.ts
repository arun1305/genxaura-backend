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
import { AuthTokens, JwtPayload } from '@genxaura/types';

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
  async loginWithPhone(dto: PhoneLoginDto): Promise<{ tokens: AuthTokens; isNew: boolean }> {
    const decoded = await this.verifyFirebaseToken(dto.idToken);

    if (decoded.phone_number !== dto.phone) {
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

    const tokens = await this.generateTokens(user._id.toString(), user.phone);
    await this.storeRefreshToken(user._id.toString(), tokens.refreshToken);

    return { tokens, isNew };
  }

  // ── Google OAuth ──────────────────────────────────────────────────────
  async loginWithGoogle(dto: GoogleLoginDto): Promise<{ tokens: AuthTokens; isNew: boolean }> {
    const decoded = await this.verifyFirebaseToken(dto.idToken);

    let user = await this.userModel.findOne({ email: decoded.email });
    let isNew = false;

    if (!user) {
      user = await this.userModel.create({
        email: decoded.email,
        firebaseUid: decoded.uid,
        authProvider: AuthProvider.GOOGLE,
        isVerified: decoded.email_verified ?? true,
      });
      await this.profileModel.create({ userId: user._id });
      isNew = true;
    }

    const tokens = await this.generateTokens(user._id.toString(), user.email);
    await this.storeRefreshToken(user._id.toString(), tokens.refreshToken);

    return { tokens, isNew };
  }

  // ── Apple OAuth ───────────────────────────────────────────────────────
  async loginWithApple(dto: AppleLoginDto): Promise<{ tokens: AuthTokens; isNew: boolean }> {
    const decoded = await this.verifyFirebaseToken(dto.idToken);

    const email = decoded.email || dto.email;
    let user = await this.userModel.findOne({
      $or: [{ firebaseUid: decoded.uid }, ...(email ? [{ email }] : [])],
    });
    let isNew = false;

    if (!user) {
      user = await this.userModel.create({
        email,
        firebaseUid: decoded.uid,
        authProvider: AuthProvider.APPLE,
        isVerified: true,
      });
      await this.profileModel.create({ userId: user._id });
      isNew = true;
    }

    const tokens = await this.generateTokens(user._id.toString(), email);
    await this.storeRefreshToken(user._id.toString(), tokens.refreshToken);

    return { tokens, isNew };
  }

  // ── Email / Password ──────────────────────────────────────────────────
  async register(dto: RegisterEmailDto): Promise<{ tokens: AuthTokens; isNew: boolean }> {
    const existing = await this.userModel.findOne({ email: dto.email });
    if (existing) throw new ConflictException('Email already registered');

    const hashed = await bcrypt.hash(dto.password, 12);
    const user = await this.userModel.create({
      email: dto.email,
      password: hashed,
      authProvider: AuthProvider.EMAIL,
    });
    await this.profileModel.create({ userId: user._id });

    const tokens = await this.generateTokens(user._id.toString(), user.email);
    await this.storeRefreshToken(user._id.toString(), tokens.refreshToken);

    return { tokens, isNew: true };
  }

  async loginWithEmail(dto: EmailLoginDto): Promise<{ tokens: AuthTokens; isNew: boolean }> {
    const user = await this.userModel.findOne({ email: dto.email }).select('+password');
    if (!user || !user.password) throw new UnauthorizedException('Invalid credentials');

    const valid = await bcrypt.compare(dto.password, user.password);
    if (!valid) throw new UnauthorizedException('Invalid credentials');

    const tokens = await this.generateTokens(user._id.toString(), user.email);
    await this.storeRefreshToken(user._id.toString(), tokens.refreshToken);

    return { tokens, isNew: false };
  }

  // ── Refresh Token ─────────────────────────────────────────────────────
  async refreshTokens(dto: RefreshTokenDto): Promise<AuthTokens> {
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

    const match = await bcrypt.compare(dto.refreshToken, user.refreshToken);
    if (!match) throw new UnauthorizedException('Refresh token mismatch');

    const tokens = await this.generateTokens(user._id.toString(), user.email || user.phone);
    await this.storeRefreshToken(user._id.toString(), tokens.refreshToken);

    return tokens;
  }

  // ── Logout ────────────────────────────────────────────────────────────
  async logout(userId: string): Promise<void> {
    await this.userModel.findByIdAndUpdate(userId, { $unset: { refreshToken: 1 } });
  }

  // ── Update FCM Token ──────────────────────────────────────────────────
  async updateFcmToken(userId: string, fcmToken: string): Promise<void> {
    await this.userModel.findByIdAndUpdate(userId, { fcmToken });
  }

  // ── Helpers ───────────────────────────────────────────────────────────
  private async verifyFirebaseToken(idToken: string): Promise<admin.auth.DecodedIdToken> {
    try {
      return await this.firebaseAdmin.auth().verifyIdToken(idToken);
    } catch (err) {
      throw new UnauthorizedException(`Firebase token invalid: ${err.message}`);
    }
  }

  private async generateTokens(userId: string, identifier?: string): Promise<AuthTokens> {
    const payload: JwtPayload = { sub: userId };
    if (identifier?.includes('@')) payload.email = identifier;
    else if (identifier) payload.phone = identifier;

    const [accessToken, refreshToken] = await Promise.all([
      this.jwtService.signAsync(payload, {
        secret: this.configService.get<string>('JWT_SECRET'),
        expiresIn: this.configService.get<string>('JWT_EXPIRES_IN', '7d'),
      }),
      this.jwtService.signAsync(payload, {
        secret: this.configService.get<string>('JWT_REFRESH_SECRET'),
        expiresIn: this.configService.get<string>('JWT_REFRESH_EXPIRES_IN', '30d'),
      }),
    ]);

    return { accessToken, refreshToken };
  }

  private async storeRefreshToken(userId: string, refreshToken: string): Promise<void> {
    const hashed = await bcrypt.hash(refreshToken, 10);
    await this.userModel.findByIdAndUpdate(userId, { refreshToken: hashed });
  }
}
