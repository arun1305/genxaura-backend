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
    let prefs = await this.prefModel.findOne({ userId: new Types.ObjectId(userId) });
    if (!prefs) {
      prefs = await this.prefModel.create({ userId: new Types.ObjectId(userId) });
    }
    return prefs;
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
