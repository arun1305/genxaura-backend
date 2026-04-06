/**
 * Admin Seeder
 * ─────────────────────────────────────────────────────────────────────────────
 * Creates a default admin user + matching profile if they don't already exist.
 *
 * Usage:
 *   cd apps/backend
 *   npx ts-node -r tsconfig-paths/register src/scripts/seed-admin.ts
 *
 * Admin credentials:
 *   Email    : admin@genxaura.com
 *   Password : GenXAura@Admin2024
 * ─────────────────────────────────────────────────────────────────────────────
 */

import mongoose, { Schema, Document } from 'mongoose';
import * as bcrypt from 'bcrypt';

const MONGODB_URI =
  process.env.MONGODB_URI || 'mongodb://localhost:27017/genxaura';

const ADMIN_EMAIL    = 'admin@genxaura.com';
const ADMIN_PASSWORD = 'GenXAura@Admin2024';

// ── Minimal User schema (mirrors user.schema.ts) ──────────────────────────
interface IUser extends Document {
  email: string;
  password: string;
  authProvider: string;
  isActive: boolean;
  isVerified: boolean;
  isAdmin: boolean;
  isShadowBanned: boolean;
  strikeCount: number;
  isBanned: boolean;
  livenessVerified: boolean;
  idVerified: boolean;
  blockedUsers: mongoose.Types.ObjectId[];
  reportedUsers: mongoose.Types.ObjectId[];
}

const UserSchema = new Schema<IUser>(
  {
    email:           { type: String, unique: true, sparse: true, lowercase: true },
    password:        { type: String, select: false },
    authProvider:    { type: String, default: 'email' },
    isActive:        { type: Boolean, default: true },
    isVerified:      { type: Boolean, default: true },
    isAdmin:         { type: Boolean, default: false },
    isShadowBanned:  { type: Boolean, default: false },
    strikeCount:     { type: Number, default: 0 },
    isBanned:        { type: Boolean, default: false },
    livenessVerified:{ type: Boolean, default: false },
    idVerified:      { type: Boolean, default: false },
    blockedUsers:    { type: [Schema.Types.ObjectId], default: [] },
    reportedUsers:   { type: [Schema.Types.ObjectId], default: [] },
  },
  { timestamps: true, collection: 'users' },
);

// ── Minimal Profile schema (mirrors profile.schema.ts) ────────────────────
interface IProfile extends Document {
  userId: mongoose.Types.ObjectId;
  name: string;
  isOnboarded: boolean;
  lastActive: Date;
  isLivenessVerified: boolean;
  isIdVerified: boolean;
}

const ProfileSchema = new Schema<IProfile>(
  {
    userId:              { type: Schema.Types.ObjectId, ref: 'User', required: true, unique: true },
    name:                { type: String, default: 'Admin' },
    isOnboarded:         { type: Boolean, default: true },
    lastActive:          { type: Date, default: Date.now },
    isLivenessVerified:  { type: Boolean, default: false },
    isIdVerified:        { type: Boolean, default: false },
  },
  { timestamps: true, collection: 'profiles' },
);

async function seed() {
  console.log('\n🌱  GenXAura Admin Seeder');
  console.log('─'.repeat(50));

  await mongoose.connect(MONGODB_URI);
  console.log('✅  MongoDB connected');

  const UserModel    = mongoose.model<IUser>('User', UserSchema);
  const ProfileModel = mongoose.model<IProfile>('Profile', ProfileSchema);

  // ── Check if admin already exists ───────────────────────────────────────
  const existing = await UserModel.findOne({ email: ADMIN_EMAIL }).select('+password');
  if (existing) {
    // Ensure isAdmin is set even on re-runs
    if (!existing.isAdmin) {
      await UserModel.updateOne({ _id: existing._id }, { $set: { isAdmin: true } });
      console.log('🔧  Existing user found — isAdmin flag updated to true');
    } else {
      console.log('ℹ️   Admin user already exists — nothing to do');
    }

    console.log('\n┌─────────────────────────────────────────┐');
    console.log('│           Admin Login Details            │');
    console.log('├─────────────────────────────────────────┤');
    console.log(`│  URL      : http://localhost:3001        │`);
    console.log(`│  Email    : ${ADMIN_EMAIL}    │`);
    console.log(`│  Password : ${ADMIN_PASSWORD}  │`);
    console.log('└─────────────────────────────────────────┘\n');
    await mongoose.disconnect();
    return;
  }

  // ── Hash password ────────────────────────────────────────────────────────
  const hashedPassword = await bcrypt.hash(ADMIN_PASSWORD, 12);

  // ── Create User ──────────────────────────────────────────────────────────
  const adminUser = await UserModel.create({
    email:        ADMIN_EMAIL,
    password:     hashedPassword,
    authProvider: 'email',
    isActive:     true,
    isVerified:   true,
    isAdmin:      true,
  });
  console.log(`✅  Admin user created  (id: ${adminUser._id})`);

  // ── Create Profile ───────────────────────────────────────────────────────
  await ProfileModel.create({
    userId:      adminUser._id,
    name:        'GenXAura Admin',
    isOnboarded: true,
    lastActive:  new Date(),
  });
  console.log('✅  Admin profile created');

  console.log('\n┌─────────────────────────────────────────┐');
  console.log('│           Admin Login Details            │');
  console.log('├─────────────────────────────────────────┤');
  console.log(`│  URL      : http://localhost:3001        │`);
  console.log(`│  Email    : ${ADMIN_EMAIL}    │`);
  console.log(`│  Password : ${ADMIN_PASSWORD}  │`);
  console.log('└─────────────────────────────────────────┘\n');

  await mongoose.disconnect();
  console.log('✅  Done\n');
}

seed().catch((err) => {
  console.error('❌  Seeder failed:', err.message);
  process.exit(1);
});
