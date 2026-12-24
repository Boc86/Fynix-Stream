import { useCallback, useEffect, useState } from 'react';
import { useRouter } from '@/app/router';
import { useProfileStore } from '@/app/profiles-store';
import { useFocusItem } from '@/lib/focus';
import {
  createProfile,
  listProfiles,
  setActiveProfile,
  updateProfile,
  type ProfileInfo,
} from '@/lib/api';

/** Same palette as the main-process profiles service (it can't be imported renderer-side). */
const SWATCHES = ['#4f8cff', '#e50914', '#f5c518', '#2ecc71', '#b16cec', '#ff7f50', '#00bcd4', '#ff4081'];

function ProfileCard({
  profile,
  row,
  col,
  onChoose,
  onEdit,
}: {
  profile: ProfileInfo;
  row: number;
  col: number;
  onChoose: () => void;
  onEdit: () => void;
}) {
  const ref = useFocusItem(`profile-${profile.id}`, { row, col }, onChoose);
  // Badge sits at col+0.5 so D-pad right from the card lands here first,
  // then right again reaches the next card (registry picks the nearest item).
  const editRef = useFocusItem(`profile-edit-${profile.id}`, { row, col: col + 0.5 }, onEdit);
  return (
    <div className="profile-cell">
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
      <button
        ref={editRef}
        className="profile-edit"
        data-testid={`profile-edit-${profile.id}`}
        onClick={onEdit}
        aria-label={`Edit ${profile.name}`}
        title="Edit profile"
      >
        ✎
      </button>
    </div>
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

function Swatch({
  color,
  index,
  on,
  onPick,
}: {
  color: string;
  index: number;
  on: boolean;
  onPick: () => void;
}) {
  const ref = useFocusItem(`picker-color-${index}`, { row: 6, col: index }, onPick);
  return (
    <button
      ref={ref}
      className={`picker-swatch${on ? ' on' : ''}`}
      data-testid={`picker-color-${index}`}
      style={{ background: color }}
      onClick={onPick}
      aria-label={`Colour ${color}`}
    />
  );
}

/** Who's-watching screen: switch, rename, recolour or add profiles. MDBList sign-in,
 *  watchlist and resume points are all per profile. */
export function ProfilePicker() {
  const [profiles, setProfiles] = useState<ProfileInfo[]>([]);
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState('');
  const [editing, setEditing] = useState<ProfileInfo | null>(null);
  const [editName, setEditName] = useState('');
  const [editColor, setEditColor] = useState(SWATCHES[0]);
  const replace = useRouter((s) => s.replace);
  const setProfile = useProfileStore((s) => s.setProfile);
  const activeProfile = useProfileStore((s) => s.profile);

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

  const openEdit = useCallback((p: ProfileInfo) => {
    setAdding(false);
    setName('');
    setEditing(p);
    setEditName(p.name);
    setEditColor(p.color);
  }, []);

  const closeEdit = useCallback(() => setEditing(null), []);

  const saveEdit = useCallback(async () => {
    if (!editing) return;
    const updated = await updateProfile(editing.id, {
      name: editName.trim() || editing.name,
      color: editColor,
    });
    if (updated) {
      setProfiles((prev) => prev.map((p) => (p.id === updated.id ? updated : p)));
      // Keep the navbar avatar in sync when editing the active profile.
      if (activeProfile?.id === updated.id) setProfile(updated);
    }
    setEditing(null);
  }, [editing, editName, editColor, activeProfile, setProfile]);

  const nameRef = useFocusItem('picker-name', { row: 5, col: 0 });
  const confirmRef = useFocusItem('picker-add-confirm', { row: 6, col: 0 }, add);
  const cancelRef = useFocusItem('picker-add-cancel', { row: 6, col: 1 }, cancel);

  // Edit panel shares the rows below the grid with the add panel.
  const editNameRef = useFocusItem('picker-edit-name', { row: 5, col: 0 });
  const editSaveRef = useFocusItem('picker-edit-save', { row: 7, col: 0 }, () => void saveEdit());
  const editCancelRef = useFocusItem('picker-edit-cancel', { row: 7, col: 1 }, closeEdit);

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
            onEdit={() => openEdit(p)}
          />
        ))}
        {!adding && !editing ? (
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
      {editing ? (
        <div className="picker-edit" data-testid="picker-edit">
          <p className="muted">
            Editing <strong>{editing.name}</strong>
          </p>
          <input
            ref={editNameRef}
            className="picker-input"
            data-testid="picker-edit-name"
            type="text"
            value={editName}
            placeholder="Profile name"
            maxLength={24}
            autoComplete="off"
            spellCheck={false}
            onChange={(e) => setEditName(e.target.value)}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === 'Enter') {
                e.preventDefault();
                void saveEdit();
              }
            }}
          />
          <div className="picker-swatches" data-testid="picker-swatches">
            {SWATCHES.map((c, i) => (
              <Swatch key={c} color={c} index={i} on={editColor === c} onPick={() => setEditColor(c)} />
            ))}
          </div>
          <div className="picker-edit-actions">
            <button ref={editSaveRef} className="btn primary" data-testid="picker-edit-save" onClick={() => void saveEdit()}>
              Save
            </button>
            <button ref={editCancelRef} className="btn" data-testid="picker-edit-cancel" onClick={closeEdit}>
              Cancel
            </button>
          </div>
        </div>
      ) : null}
    </main>
  );
}