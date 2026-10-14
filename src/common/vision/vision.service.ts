import { Injectable, Logger } from '@nestjs/common';
import * as admin from 'firebase-admin';

export interface ModerationResult {
  approved: boolean;
  /** false when the Vision API could not be reached — callers must fall back to human review. */
  checked: boolean;
  reason?: string;
}

export interface FaceDetectionResult {
  checked: boolean;
  faceCount: number;
  /** Detection confidence (0-1) of the most prominent face. */
  confidence: number;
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
    const annotation = await this.annotate(fileBuffer, firebaseAdmin, [
      { type: 'SAFE_SEARCH_DETECTION', maxResults: 1 },
    ]);
    if (!annotation) return { approved: false, checked: false };

    const safe = annotation.safeSearchAnnotation;
    if (safe) {
      const BLOCK_LEVELS = ['LIKELY', 'VERY_LIKELY'];
      if (BLOCK_LEVELS.includes(safe.adult)) {
        return { approved: false, checked: true, reason: 'Adult content detected' };
      }
      if (BLOCK_LEVELS.includes(safe.violence)) {
        return { approved: false, checked: true, reason: 'Violent content detected' };
      }
      if (BLOCK_LEVELS.includes(safe.racy)) {
        return { approved: false, checked: true, reason: 'Explicit content detected' };
      }
    }
    return { approved: true, checked: true };
  }

  async detectFaces(fileBuffer: Buffer, firebaseAdmin: typeof admin): Promise<FaceDetectionResult> {
    const annotation = await this.annotate(fileBuffer, firebaseAdmin, [
      { type: 'FACE_DETECTION', maxResults: 5 },
    ]);
    if (!annotation) return { checked: false, faceCount: 0, confidence: 0 };

    const faces = annotation.faceAnnotations || [];
    return {
      checked: true,
      faceCount: faces.length,
      confidence: faces[0]?.detectionConfidence ?? 0,
    };
  }

  /** Calls the Vision API; returns null when it is unavailable (never throws). */
  private async annotate(fileBuffer: Buffer, firebaseAdmin: typeof admin, features: object[]): Promise<any | null> {
    try {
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
          requests: [{ image: { content: fileBuffer.toString('base64') }, features }],
        }),
      });

      if (!response.ok) {
        this.logger.warn(`Vision API returned ${response.status}`);
        return null;
      }
      const result = await response.json();
      return result?.responses?.[0] ?? null;
    } catch (err) {
      this.logger.warn(`Vision API unavailable: ${err?.message}`);
      return null;
    }
  }
}
