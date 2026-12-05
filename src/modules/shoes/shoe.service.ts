import { AddShoeDto, LogRunDto, ShoeRecord, ShoeRunLogRecord } from './shoe.types';
import { UserRecord } from '../auth/auth.types';
import { DatabaseService } from '../../database/db.service';

export class ShoeService {
  private static shoes = new Map<string, ShoeRecord>(); // shoeId -> record

  static {
    this.seedDefaultShoes();
  }

  /**
   * Retrieves all shoes owned by an athlete.
   */
  static async getUserShoes(userId: string): Promise<ShoeRecord[]> {
    const list: ShoeRecord[] = [];
    for (const shoe of this.shoes.values()) {
      if (
        shoe.userId === userId ||
        (!userId && shoe.userId.startsWith('usr_guest_')) ||
        (userId.startsWith('usr_guest_') && shoe.userId.startsWith('usr_guest_'))
      ) {
        list.push(shoe);
      }
    }
    return list;
  }

  static async getAllOrSeedShoes(): Promise<ShoeRecord[]> {
    return Array.from(this.shoes.values());
  }

  /**
   * Adds a new pair of shoes to the user's locker.
   */
  static async addShoe(dto: AddShoeDto, user: UserRecord): Promise<ShoeRecord> {
    const userShoes = await this.getUserShoes(user.id);
    const shouldBeCurrent = dto.isCurrent ?? (userShoes.length === 0);

    const id = `shoe_${Date.now()}`;
    const newShoe: ShoeRecord = {
      id,
      userId: user.id,
      brand: dto.brand,
      model: dto.model,
      nickname: dto.nickname,
      distanceKm: dto.distanceKm || 0,
      wearThresholdKm: dto.wearThresholdKm,
      isCurrent: shouldBeCurrent,
      runs: [],
      createdAt: new Date().toISOString(),
    };

    if (shouldBeCurrent) {
      // Deactivate other active shoes for this user
      for (const s of userShoes) {
        if (s.isCurrent) {
          s.isCurrent = false;
          this.shoes.set(s.id, s);
        }
      }
    }

    this.shoes.set(id, newShoe);
    DatabaseService.upsert('shoes', newShoe).catch((e) => console.error('[DB] Shoe persist error:', e));
    return newShoe;
  }

  /**
   * Sets a specific shoe as active.
   */
  static async setCurrentShoe(shoeId: string, user: UserRecord): Promise<void> {
    const userShoes = await this.getUserShoes(user.id);
    const target = userShoes.find(s => s.id === shoeId) || this.shoes.get(shoeId);

    if (!target) {
      throw {
        statusCode: 404,
        code: 'SHOE_NOT_FOUND',
        message: 'Shoe not found in your locker.',
      };
    }

    target.isCurrent = true;
    this.shoes.set(shoeId, target);
    DatabaseService.upsert('shoes', target).catch((e) => console.error('[DB] Shoe update error:', e));

    for (const [id, s] of this.shoes.entries()) {
      if (id !== shoeId && (s.userId === user.id || s.userId.startsWith('usr_guest_'))) {
        s.isCurrent = false;
        this.shoes.set(id, s);
        DatabaseService.upsert('shoes', s).catch(() => {});
      }
    }
  }

  /**
   * Logs mileage on a pair of shoes.
   */
  static async logRun(shoeId: string, dto: LogRunDto, user: UserRecord): Promise<ShoeRecord> {
    const shoe = this.shoes.get(shoeId);

    if (!shoe) {
      throw {
        statusCode: 404,
        code: 'SHOE_NOT_FOUND',
        message: 'Shoe not found in your locker.',
      };
    }

    if (
      user.id &&
      !user.id.startsWith('usr_guest_') &&
      shoe.userId &&
      !shoe.userId.startsWith('usr_guest_') &&
      shoe.userId !== user.id
    ) {
      throw {
        statusCode: 403,
        code: 'SHOE_FORBIDDEN',
        message: 'You are not authorized to modify this shoe.',
      };
    }

    const distanceKmToAdd = dto.unit === 'Miles' ? dto.distance * 1.60934 : dto.distance;
    const runRecord: ShoeRunLogRecord = {
      id: `run_${Date.now()}`,
      date: dto.date,
      distance: dto.distance,
      unit: dto.unit,
      notes: dto.notes,
    };

    shoe.distanceKm = Math.round((shoe.distanceKm + distanceKmToAdd) * 10) / 10;
    shoe.runs.unshift(runRecord);
    this.shoes.set(shoeId, shoe);
    DatabaseService.upsert('shoes', shoe).catch((e) => console.error('[DB] Shoe update error:', e));

    return shoe;
  }

  /**
   * Deletes shoe from athlete's locker.
   */
  static async deleteShoe(shoeId: string, user: UserRecord): Promise<void> {
    const shoe = this.shoes.get(shoeId);

    if (!shoe) {
      throw {
        statusCode: 404,
        code: 'SHOE_NOT_FOUND',
        message: 'Shoe not found in your locker.',
      };
    }

    if (
      user.id &&
      !user.id.startsWith('usr_guest_') &&
      shoe.userId &&
      !shoe.userId.startsWith('usr_guest_') &&
      shoe.userId !== user.id
    ) {
      throw {
        statusCode: 403,
        code: 'SHOE_FORBIDDEN',
        message: 'You are not authorized to modify this shoe.',
      };
    }

    this.shoes.delete(shoeId);
    DatabaseService.delete('shoes', shoeId).catch((e) => console.error('[DB] Shoe delete error:', e));

    // If deleted shoe was current, activate next remaining shoe
    const remaining = await this.getUserShoes(user.id);
    if (remaining.length > 0 && !remaining.some(s => s.isCurrent)) {
      remaining[0].isCurrent = true;
      this.shoes.set(remaining[0].id, remaining[0]);
      DatabaseService.upsert('shoes', remaining[0]).catch(() => {});
    }
  }

  private static seedDefaultShoes(): void {
    // Zero hardcoded seed shoes. Athletes log their real shoe locker.
  }
}
