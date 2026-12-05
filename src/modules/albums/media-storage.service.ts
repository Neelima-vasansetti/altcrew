import fs from 'fs/promises';
import path from 'path';
import crypto from 'crypto';
import { ENV } from '../../config/env.config';

export interface StoredPhotoResult {
  id: string;
  url: string;
  filename: string;
  sizeBytes: number;
  uploadedAt: string;
  bibNumbersDetected?: string[];
}

/**
 * Media Storage Service
 * Handles disk/cloud file ingestion, directory management, and serving for Flash Albums.
 */
export class MediaStorageService {
  private static photosDir = path.join(ENV.STORAGE.UPLOAD_DIR, 'photos');
  private static initialized = false;

  static async init(): Promise<void> {
    if (this.initialized) return;
    try {
      await fs.mkdir(this.photosDir, { recursive: true });
      this.initialized = true;
    } catch (e) {
      console.error('[MEDIA] Failed to initialize media storage directory:', e);
    }
  }

  /**
   * Saves a base64 encoded photo or image buffer to disk.
   */
  static async savePhoto(
    base64Data: string,
    originalName: string = 'athlete_run.jpg',
    bibNumbers: string[] = []
  ): Promise<StoredPhotoResult> {
    await this.init();

    // Clean data URI prefix if present (e.g. data:image/jpeg;base64,...)
    const cleanBase64 = base64Data.replace(/^data:image\/\w+;base64,/, '');
    const buffer = Buffer.from(cleanBase64, 'base64');

    const ext = path.extname(originalName) || '.jpg';
    const fileId = `ph_${Date.now()}_${crypto.randomBytes(6).toString('hex')}`;
    const filename = `${fileId}${ext}`;
    const targetPath = path.join(this.photosDir, filename);

    await fs.writeFile(targetPath, buffer);

    // Public URL served by express.static on /uploads
    const publicUrl = `/uploads/photos/${filename}`;

    return {
      id: fileId,
      url: publicUrl,
      filename,
      sizeBytes: buffer.length,
      uploadedAt: new Date().toISOString(),
      bibNumbersDetected: bibNumbers,
    };
  }

  /**
   * Deletes a stored photo from disk.
   */
  static async deletePhoto(filename: string): Promise<boolean> {
    try {
      const filePath = path.join(this.photosDir, filename);
      await fs.unlink(filePath);
      return true;
    } catch {
      return false;
    }
  }
}
