/**
 * One-off data repair for the ObjectId schema fix
 * ─────────────────────────────────────────────────────────────────────────────
 * Before the fix, reference fields declared as `type: Types.ObjectId` were compiled by
 * Mongoose as `Mixed`, so upserts keyed by a string id stored the id as a *string*.
 * In practice this left most users with two profile documents (one ObjectId-keyed,
 * created at registration, and one string-keyed holding the real profile data).
 *
 * This script:
 *   1. Merges duplicate profiles per user (keeps the most complete one) and converts
 *      string `userId`s to ObjectIds.
 *   2. Converts any remaining string ids in other reference fields to ObjectIds
 *      (dropping string duplicates on unique-per-user collections).
 *   3. Backfills `matches.pairKey` (one match per user pair) so the unique index can build.
 *
 * Usage:   MONGODB_URI=... npm run migrate:objectid-refs           (dry run — reports only)
 *          MONGODB_URI=... npm run migrate:objectid-refs -- --apply
 * Take a backup first. Safe to re-run.
 * ─────────────────────────────────────────────────────────────────────────────
 */

import mongoose, { Types } from 'mongoose';

const MONGODB_URI = process.env.MONGODB_URI || 'mongodb://localhost:27017/genxaura';
const APPLY = process.argv.includes('--apply');

const isHexId = (v: unknown): v is string => typeof v === 'string' && /^[a-f0-9]{24}$/i.test(v);

// collection → reference fields that may hold string ids
const REF_FIELDS: Record<string, string[]> = {
  subscriptions: ['userId'],
  purchases: ['userId'],
  roses: ['fromUser', 'toUser'],
  swipes: ['fromUser', 'toUser'],
  messages: ['matchId', 'senderId'],
  matches: ['lastMessage'],
  reports: ['reporterId', 'reportedUserId'],
  moderation_actions: ['userId', 'reportId'],
  text_flags: ['senderId', 'recipientId'],
  notification_preferences: ['userId'],
  verifications: ['userId'],
  emergency_shares: ['userId'],
  broadcasts: ['createdBy'],
};

// Collections where a user may own only one document — a string-keyed duplicate is dropped
const UNIQUE_PER_USER = new Set(['subscriptions', 'notification_preferences']);

function profileScore(p: any): number {
  return (
    (p.isOnboarded ? 1000 : 0) +
    (p.photos?.length ?? 0) * 10 +
    (p.name ? 5 : 0) +
    (p.dob ? 5 : 0) +
    (p.gender ? 5 : 0)
  );
}

async function run() {
  await mongoose.connect(MONGODB_URI);
  const db = mongoose.connection.db;
  console.log(`Connected. Mode: ${APPLY ? 'APPLY' : 'DRY RUN (pass --apply to write)'}\n`);

  // ── 1. Profiles ──────────────────────────────────────────────────────────
  const profiles = db.collection('profiles');
  const stringProfiles = await profiles.find({ userId: { $type: 'string' } }).toArray();
  let merged = 0;
  let converted = 0;
  for (const sp of stringProfiles) {
    if (!isHexId(sp.userId)) continue;
    const oid = new Types.ObjectId(sp.userId);
    const twin = await profiles.findOne({ userId: oid });
    if (twin) {
      // Keep the more complete document, delete the other
      const keep = profileScore(sp) >= profileScore(twin) ? sp : twin;
      const drop = keep === sp ? twin : sp;
      merged++;
      if (APPLY) {
        await profiles.deleteOne({ _id: drop._id });
        if (keep === sp) await profiles.updateOne({ _id: sp._id }, { $set: { userId: oid } });
      }
    } else {
      converted++;
      if (APPLY) await profiles.updateOne({ _id: sp._id }, { $set: { userId: oid } });
    }
  }
  console.log(`profiles: ${merged} duplicate pairs merged, ${converted} string ids converted`);

  // ── 2. Other reference fields ────────────────────────────────────────────
  for (const [name, fields] of Object.entries(REF_FIELDS)) {
    const col = db.collection(name);
    for (const field of fields) {
      const docs = await col.find({ [field]: { $type: 'string' } }).project({ [field]: 1 }).toArray();
      let fixed = 0;
      let dropped = 0;
      for (const d of docs) {
        if (!isHexId(d[field])) continue;
        const oid = new Types.ObjectId(d[field]);
        if (UNIQUE_PER_USER.has(name) && (await col.findOne({ [field]: oid }))) {
          dropped++;
          if (APPLY) await col.deleteOne({ _id: d._id });
        } else {
          fixed++;
          if (APPLY) await col.updateOne({ _id: d._id }, { $set: { [field]: oid } });
        }
      }
      if (fixed || dropped) console.log(`${name}.${field}: ${fixed} converted, ${dropped} duplicates dropped`);
    }
  }

  // ── 3. Match pair keys ───────────────────────────────────────────────────
  const matches = db.collection('matches');
  const unkeyed = await matches.find({ pairKey: { $exists: false } }).sort({ isActive: -1, lastMessageAt: -1 }).toArray();
  let keyed = 0;
  let duplicates = 0;
  const seen = new Set<string>();
  for (const m of unkeyed) {
    if (!Array.isArray(m.users) || m.users.length !== 2) continue;
    const key = m.users.map((u: any) => u.toString()).sort().join(':');
    // Only the first (active / most recent) match per pair gets the key; extra legacy duplicates stay unkeyed
    if (seen.has(key) || (await matches.findOne({ pairKey: key }))) {
      duplicates++;
      continue;
    }
    seen.add(key);
    keyed++;
    if (APPLY) await matches.updateOne({ _id: m._id }, { $set: { pairKey: key } });
  }
  console.log(`matches: ${keyed} pairKeys backfilled, ${duplicates} legacy duplicate matches left unkeyed`);

  await mongoose.disconnect();
  console.log(`\nDone${APPLY ? '' : ' (dry run — nothing written)'}.`);
}

run().catch((err) => {
  console.error('Migration failed:', err);
  process.exit(1);
});
