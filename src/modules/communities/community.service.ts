import { CryptoUtil } from '../../utils/crypto.util';
import { UserRecord } from '../auth/auth.types';
import { DatabaseService } from '../../database/db.service';
import {
  AddStaffDto,
  CheckInStaffRecord,
  CommunityAnnouncementRecord,
  CommunityRecord,
  CreateAnnouncementDto,
  CreateCommunityDto,
  VerifyStaffPinDto,
} from './community.types';

export class CommunityService {
  private static communities = new Map<string, CommunityRecord>();
  private static userMemberships = new Map<string, Set<string>>(); // userId -> Set of communityIds

  static {
    this.init().catch((err) => console.warn('[COMMUNITIES] Init warning:', err));
  }

  static async init(): Promise<void> {
    try {
      const persisted = await DatabaseService.getCollection<CommunityRecord>('communities', []);
      for (const c of persisted) {
        this.communities.set(c.id, c);
      }
      if (this.communities.size > 0) {
        console.log(`[COMMUNITIES] Loaded ${this.communities.size} community/communities from storage.`);
      }
    } catch (err) {
      console.warn('[COMMUNITIES] Failed to initialize communities:', err);
    }
  }

  private static async persist(comm?: CommunityRecord): Promise<void> {
    try {
      if (comm) {
        await DatabaseService.saveCommunityToPg(comm);
      }
      await DatabaseService.saveCollection('communities', Array.from(this.communities.values()));
    } catch (err) {
      console.warn('[COMMUNITIES] Failed to persist communities:', err);
    }
  }

  static async getCommunities(): Promise<CommunityRecord[]> {
    return Array.from(this.communities.values());
  }

  static async getCommunityById(id: string): Promise<CommunityRecord> {
    let comm = this.communities.get(id);
    if (!comm) {
      const persisted = await DatabaseService.getCollection<CommunityRecord>('communities', []);
      for (const c of persisted) {
        this.communities.set(c.id, c);
      }
      comm = this.communities.get(id);
    }
    if (!comm) {
      throw {
        statusCode: 404,
        code: 'COMMUNITY_NOT_FOUND',
        message: `Community '${id}' does not exist.`,
      };
    }
    return comm;
  }

  /**
   * Retrieves communities owned/hosted by a specific user.
   */
  static async getHostedCommunities(ownerId: string): Promise<CommunityRecord[]> {
    const list: CommunityRecord[] = [];
    for (const c of this.communities.values()) {
      if (c.hostOwnerId === ownerId) {
        list.push(c);
      }
    }
    return list;
  }

  /**
   * Creates a new community.
   */
  static async createCommunity(dto: CreateCommunityDto, owner: UserRecord): Promise<CommunityRecord> {
    // Check handle collision
    for (const c of this.communities.values()) {
      if (c.handle === dto.handle) {
        if (c.hostOwnerId === owner.id || (owner.phone && c.hostOwnerId === owner.phone)) {
          return c;
        }
        throw {
          statusCode: 409,
          code: 'HANDLE_TAKEN',
          message: `The community handle '@${dto.handle}' is already taken.`,
        };
      }
    }

    const id = `comm_${Date.now()}`;
    const newComm: CommunityRecord = {
      id,
      name: dto.name,
      handle: dto.handle,
      description: dto.description,
      logoUrl: dto.logoUrl || '',
      coverUrl: dto.coverUrl || '',
      memberCount: 1,
      hostOwnerId: owner.id,
      locationCity: dto.locationCity || 'Bengaluru',
      membershipTiers: [
        {
          id: `tier_${id}_free`,
          communityId: id,
          name: 'Free Community Athlete',
          priceMonthly: 0,
          priceAnnual: 0,
          perks: ['Open event registrations', 'Public chat feed'],
          activeMembersCount: 1,
        },
        {
          id: `tier_${id}_vip`,
          communityId: id,
          name: 'Club Supporter',
          priceMonthly: 499,
          priceAnnual: 4999,
          perks: ['Priority RSVP', 'Exclusive merch discount', 'Members-only track workouts'],
          activeMembersCount: 0,
          isFeatured: true,
        },
      ],
      announcements: [],
      staffMembers: [],
      createdAt: new Date().toISOString(),
    };

    this.communities.set(id, newComm);
    await this.persist(newComm);

    // Auto-join creator
    const userSet = this.userMemberships.get(owner.id) || new Set<string>();
    userSet.add(id);
    this.userMemberships.set(owner.id, userSet);

    return newComm;
  }

  /**
   * Joins or leaves a community.
   */
  static async toggleJoin(communityId: string, user: UserRecord): Promise<{ isJoined: boolean; memberCount: number }> {
    const comm = await this.getCommunityById(communityId);
    const userSet = this.userMemberships.get(user.id) || new Set<string>();
    const isCurrentlyJoined = userSet.has(communityId);

    if (isCurrentlyJoined) {
      userSet.delete(communityId);
      comm.memberCount = Math.max(1, comm.memberCount - 1);
    } else {
      userSet.add(communityId);
      comm.memberCount += 1;
    }

    this.userMemberships.set(user.id, userSet);
    this.communities.set(communityId, comm);
    await this.persist(comm);

    return {
      isJoined: !isCurrentlyJoined,
      memberCount: comm.memberCount,
    };
  }

  /**
   * Adds staff volunteer and securely hashes their scanner PIN.
   */
  static async addStaffMember(
    communityId: string,
    dto: AddStaffDto,
    owner: UserRecord
  ): Promise<CheckInStaffRecord> {
    const comm = await this.getCommunityById(communityId);

    if (comm.hostOwnerId !== owner.id && owner.role !== 'organiser') {
      throw {
        statusCode: 403,
        code: 'FORBIDDEN',
        message: 'Only the host organiser can assign staff members.',
      };
    }

    const salt = CryptoUtil.generateSecureToken(16);
    const hashedPinCode = CryptoUtil.hashSha256(dto.pinCode, salt);

    const staffRecord: CheckInStaffRecord = {
      id: `stf_${Date.now()}`,
      communityId,
      name: dto.name,
      email: dto.email,
      hashedPinCode,
      pinSalt: salt,
      role: dto.role,
      assignedEventIds: dto.assignedEventIds || [],
      active: true,
      createdAt: new Date().toISOString(),
    };

    comm.staffMembers.push(staffRecord);
    this.communities.set(communityId, comm);
    await this.persist(comm);

    return staffRecord;
  }

  /**
   * Verifies volunteer scanner PIN for field check-in gates.
   */
  static async verifyStaffPin(dto: VerifyStaffPinDto): Promise<{ success: boolean; staff: Omit<CheckInStaffRecord, 'hashedPinCode' | 'pinSalt'> }> {
    const comm = await this.getCommunityById(dto.communityId);
    let matchedStaff: CheckInStaffRecord | undefined;

    for (const staff of comm.staffMembers) {
      if (!staff.active) continue;
      const computedHash = CryptoUtil.hashSha256(dto.pinCode, staff.pinSalt);
      if (CryptoUtil.timingSafeEqual(computedHash, staff.hashedPinCode)) {
        matchedStaff = staff;
        break;
      }
    }

    if (!matchedStaff) {
      throw {
        statusCode: 401,
        code: 'INVALID_STAFF_PIN',
        message: 'Invalid staff scanner PIN code for this community.',
      };
    }

    const { hashedPinCode, pinSalt, ...safeStaff } = matchedStaff;
    return {
      success: true,
      staff: safeStaff,
    };
  }

  /**
   * Publishes announcement.
   */
  static async createAnnouncement(
    communityId: string,
    dto: CreateAnnouncementDto,
    author: UserRecord
  ): Promise<CommunityAnnouncementRecord> {
    const comm = await this.getCommunityById(communityId);

    const announcement: CommunityAnnouncementRecord = {
      id: `ann_${Date.now()}`,
      communityId,
      title: dto.title,
      content: dto.content,
      createdAt: new Date().toISOString(),
      targetGroup: dto.targetGroup || 'all',
      authorName: author.name,
    };

    comm.announcements.unshift(announcement);
    this.communities.set(communityId, comm);
    await this.persist(comm);

    return announcement;
  }

  private static seedDefaultCommunity(): void {
    // Zero hardcoded seed communities. Communities are created dynamically.
  }
}
