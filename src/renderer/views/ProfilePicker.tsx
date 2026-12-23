import { useCallback, useEffect, useState } from 'react';
import { useRouter } from '@/app/router';
import { useProfileStore } from '@/app/profiles-store';
import { useFocusItem } from '@/lib/focus';
import { createProfile, listProfiles, setActiveProfile, type ProfileInfo } from '@/lib/api';

function ProfileCard({
  profile,
  row,
  col,
  onChoose,
}: {
  profile: ProfileInfo;
  row: number;
  col: number;
  onChoose: () => void;
}) {
  const ref = useFocusItem(`profile-${profile.id}`, { row, col }, onChoose);
  return (
    <button
      ref={ref}
      className="profile-card"
      data-testid={`profile-${profile.id}`}
      onClick={onChoose}
      aria-label={`Switch to ${profile.name}`}
    >
      <span className="profile-avatar" style={{ background: profile.color }}>
        {profile.name.slice(0, 1).toUpperCase()}
      </span>
      <span className="profile-name">{profile.name}</span>
    </button>
  );
}

function AddCard({ row, col, onAdd }: { row: number; col: number; onAdd: () => void }) {
  const ref = useFocusItem('picker-add', { row, col }, onAdd);
  return (
    <button ref={ref} className="profile-card add" data-testid="picker-add" onClick={onAdd}>
      <span className="plus">+</span>
      <span className="profile-name">Add profile</span>
    </button>
  );
}

/** Who's-watching screen: switch profiles (MDBList key + resume are per profile) or add one. */
export function ProfilePicker() {
  const [profiles, setProfiles] = useState<ProfileInfo[]>([]);
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState('');
  const replace = useRouter((s) => s.replace);
  const setProfile = useProfileStore((s) => s.setProfile);

  useEffect(() => {
    void listProfiles().then(setProfiles);
  }, []);

  const choose = useCallback(
    async (p: ProfileInfo) => {
      const active = await setActiveProfile(p.id);
      setProfile(active ?? p);
      replace('home');
    },
    [replace, setProfile],
  );

  const add = useCallback(async () => {
    const p = await createProfile(name.trim() || `Profile ${profiles.length + 1}`);
    if (p) {
      setProfiles((prev) => [...prev, p]);
      setName('');
      setAdding(false);
    }
  }, [name, profiles.length]);

  const cancel = useCallback(() => {
    setAdding(false);
    setName('');
  }, []);

  const nameRef = useFocusItem('picker-name', { row: 5, col: 0 });
  const confirmRef = useFocusItem('picker-add-confirm', { row: 6, col: 0 }, add);
  const cancelRef = useFocusItem('picker-add-cancel', { row: 6, col: 1 }, cancel);

  const cols = 4;
  return (
    <main className="view picker" data-testid="profiles">
      <h1>Who's watching?</h1>
      <div className="profile-grid">
        {profiles.map((p, i) => (
          <ProfileCard
            key={p.id}
            profile={p}
            row={Math.floor(i / cols)}
            col={i % cols}
            onChoose={() => void choose(p)}
          />
        ))}
        {!adding ? (
          <AddCard
            row={Math.floor(profiles.length / cols)}
            col={profiles.length % cols}
            onAdd={() => setAdding(true)}
          />
        ) : null}
      </div>
      {adding ? (
        <div className="picker-add-row">
          <input
            ref={nameRef}
            className="picker-input"
            data-testid="picker-name-input"
            type="text"
            value={name}
            placeholder="Profile name"
            autoComplete="off"
            spellCheck={false}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === 'Enter') {
                e.preventDefault();
                void add();
              }
            }}
          />
          <button ref={confirmRef} className="btn primary" data-testid="picker-confirm" onClick={() => void add()}>
            Create
          </button>
          <button ref={cancelRef} className="btn" data-testid="picker-cancel" onClick={cancel}>
            Cancel
          </button>
        </div>
      ) : null}
    </main>
  );
}