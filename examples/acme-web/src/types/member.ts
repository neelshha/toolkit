export interface Member {
  id: string;
  name: string; // max 80
  email: string; // max 120
  role: 'Owner' | 'Admin' | 'Designer' | 'Engineer' | 'Viewer';
  status: 'active' | 'invited' | 'pending approval';
  bio?: string; // max 280
  seats: number;
  joinedAt: Date;
  tags: string[];
}
