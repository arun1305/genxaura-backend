import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import {
  NotificationPreferences,
  NotificationPreferencesDocument,
} from './schemas/notification-preferences.schema';

export type NotifPrefKey = keyof Pick<
  NotificationPreferences,
  | 'newMatch' | 'newMessage' | 'superLikeReceived' | 'likedYou'
  | 'boostActive' | 'dailyRecap' | 'reEngagement' | 'muteAll'
  | 'quietHoursEnabled' | 'quietHoursStart' | 'quietHoursEnd'
>;

@Injectable()
export class NotificationPreferencesService {
  constructor(
    @InjectModel(NotificationPreferences.name)
    private prefModel: Model<NotificationPreferencesDocument>,
  ) {}

  async getOrCreate(userId: string): Promise<NotificationPreferencesDocument> {
    const uid = new Types.ObjectId(userId);
    try {
      return await this.prefModel.findOneAndUpdate(
        { userId: uid },
        { $setOnInsert: { userId: uid } },
        { upsert: true, new: true, setDefaultsOnInsert: true },
      );
    } catch (err) {
      // Concurrent first access raced on the unique index — read the winner's document
      if (err?.code !== 11000) throw err;
      return this.prefModel.findOne({ userId: uid });
    }
  }

  async update(userId: string, updates: Partial<NotificationPreferences>): Promise<NotificationPreferencesDocument> {
    const prefs = await this.prefModel.findOneAndUpdate(
      { userId: new Types.ObjectId(userId) },
      { $set: updates },
      { upsert: true, new: true },
    );
    return prefs;
  }

  async isAllowed(userId: string, key: NotifPrefKey): Promise<boolean> {
    const prefs = await this.getOrCreate(userId);
    if (prefs.muteAll) return false;

    // Check quiet hours (approximate with UTC — good enough for push)
    if (prefs.quietHoursEnabled) {
      const hour = new Date().getUTCHours();
      const { quietHoursStart: start, quietHoursEnd: end } = prefs;
      const inQuiet = start > end
        ? hour >= start || hour < end   // wraps midnight e.g. 22-8
        : hour >= start && hour < end;
      if (inQuiet) return false;
    }

    return prefs[key] as boolean;
  }
}
