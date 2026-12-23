import { create } from 'zustand';
import type { ProfileInfo } from '@/lib/api';

/**
 * Active-profile state. `epoch` bumps on every switch so data views
 * (Home/Search/Detail) re-fetch for the new profile's MDBList key.
 */
type ProfileState = {
  profile: ProfileInfo | null;
  epoch: number;
  setProfile: (p: ProfileInfo | null) => void;
};

export const useProfileStore = create<ProfileState>((set) => ({
  profile: null,
  epoch: 0,
  setProfile: (profile) => set((s) => ({ profile, epoch: s.epoch + 1 })),
}));