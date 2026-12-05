export interface ShoeRunLogRecord {
  id: string;
  date: string;
  distance: number;
  unit: 'KM' | 'Miles';
  notes?: string;
}

export interface ShoeRecord {
  id: string;
  userId: string;
  brand: string;
  model: string;
  nickname: string;
  distanceKm: number;
  wearThresholdKm: number;
  isCurrent: boolean;
  runs: ShoeRunLogRecord[];
  createdAt: string;
}

export interface AddShoeDto {
  brand: string;
  model: string;
  nickname: string;
  distanceKm?: number;
  wearThresholdKm: number;
  isCurrent?: boolean;
}

export interface LogRunDto {
  date: string;
  distance: number;
  unit: 'KM' | 'Miles';
  notes?: string;
}
