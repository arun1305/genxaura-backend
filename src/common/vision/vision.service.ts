import { Injectable, BadRequestException, Logger } from '@nestjs/common';
import * as admin from 'firebase-admin';

export interface ModerationResult {
  approved: boolean;
  reason?: string;
}

@Injectable()
export class VisionService {
  private readonly logger = new Logger(VisionService.name);
  private readonly visionApiUrl =
    'https://vision.googleapis.com/v1/images:annotate';

  async moderateImage(
    fileBuffer: Buffer,
    mimeType: string,
    firebaseAdmin: typeof admin,
  ): Promise<ModerationResult> {
    try {
      const base64Image = fileBuffer.toString('base64');
      const accessToken = await (
        firebaseAdmin.app().options.credential as any
      ).getAccessToken();

      const response = await fetch(this.visionApiUrl, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken.access_token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          requests: [
            {
              image: { content: base64Image },
              features: [
                { type: 'SAFE_SEARCH_DETECTION', maxResults: 1 },
                { type: 'FACE_DETECTION', maxResults: 1 },
              ],
            },
          ],
        }),
      });

      if (!response.ok) {
        this.logger.warn(
          `Vision API returned ${response.status} — skipping moderation`,
        );
        return { approved: true };
      }

      const result = await response.json();
      const annotation = result?.responses?.[0];

      if (!annotation) return { approved: true };

      const safe = annotation.safeSearchAnnotation;
      if (safe) {
        const BLOCK_LEVELS = ['LIKELY', 'VERY_LIKELY'];
        if (BLOCK_LEVELS.includes(safe.adult)) {
          return { approved: false, reason: 'Adult content detected' };
        }
        if (BLOCK_LEVELS.includes(safe.violence)) {
          return { approved: false, reason: 'Violent content detected' };
        }
        if (BLOCK_LEVELS.includes(safe.racy)) {
          return { approved: false, reason: 'Explicit content detected' };
        }
      }

      return { approved: true };
    } catch (err) {
      this.logger.warn('[VisionService] Moderation check failed — allowing upload', err?.message);
      // Don't block uploads if Vision API is unavailable
      return { approved: true };
    }
  }
}
