import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Schema as MongooseSchema, Types } from 'mongoose';

export type ReportDocument = Report & Document;

export enum ReportCategory {
  FAKE_PROFILE = 'fake_profile',
  INAPPROPRIATE_PHOTOS = 'inappropriate_photos',
  HARASSMENT = 'harassment',
  SPAM = 'spam',
  UNDERAGE = 'underage',
  ABUSIVE_BEHAVIOR = 'abusive_behavior',
  HATE_SPEECH = 'hate_speech',
  SEXUAL_HARASSMENT = 'sexual_harassment',
  SCAM = 'scam',
  VIOLENCE_THREATS = 'violence_threats',
  OTHER = 'other',
}

export enum ReportStatus {
  PENDING = 'pending',
  UNDER_REVIEW = 'under_review',
  RESOLVED_ACTION_TAKEN = 'resolved_action_taken',
  RESOLVED_NO_VIOLATION = 'resolved_no_violation',
  DISMISSED = 'dismissed',
}

export enum ReportSeverity {
  LOW = 'low',
  MEDIUM = 'medium',
  HIGH = 'high',
  CRITICAL = 'critical',
}

@Schema({ timestamps: true, collection: 'reports' })
export class Report {
  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'User', required: true })
  reporterId: Types.ObjectId;

  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'User', required: true })
  reportedUserId: Types.ObjectId;

  @Prop({ type: String, enum: ReportCategory, required: true })
  category: ReportCategory;

  @Prop({ maxlength: 1000 })
  details?: string;

  @Prop({ type: [String], default: [] })
  evidence: string[]; // screenshot URLs or message IDs

  @Prop({ type: String, enum: ReportStatus, default: ReportStatus.PENDING })
  status: ReportStatus;

  @Prop({ type: String, enum: ReportSeverity, default: ReportSeverity.MEDIUM })
  severity: ReportSeverity;

  @Prop()
  resolvedAt?: Date;

  @Prop({ default: 'system' })
  resolvedBy: string;

  @Prop({ maxlength: 500 })
  resolutionNote?: string;

  // Context: was this from a chat message?
  @Prop()
  messageId?: string;

  @Prop()
  matchId?: string;
}

export const ReportSchema = SchemaFactory.createForClass(Report);
ReportSchema.index({ reportedUserId: 1, status: 1 });
ReportSchema.index({ reporterId: 1, reportedUserId: 1 });
ReportSchema.index({ status: 1, severity: 1 });

export const RESOLVED_REPORT_STATUSES = [
  ReportStatus.RESOLVED_ACTION_TAKEN,
  ReportStatus.RESOLVED_NO_VIOLATION,
  ReportStatus.DISMISSED,
];

export const OPEN_REPORT_STATUSES = [ReportStatus.PENDING, ReportStatus.UNDER_REVIEW];

/** Aggregation stage giving each report a numeric `severityRank` (critical = 0 … low = 3) for sorting. */
export const SEVERITY_RANK_STAGE = {
  $addFields: {
    severityRank: {
      $switch: {
        branches: [
          { case: { $eq: ['$severity', ReportSeverity.CRITICAL] }, then: 0 },
          { case: { $eq: ['$severity', ReportSeverity.HIGH] }, then: 1 },
          { case: { $eq: ['$severity', ReportSeverity.MEDIUM] }, then: 2 },
        ],
        default: 3,
      },
    },
  },
};
