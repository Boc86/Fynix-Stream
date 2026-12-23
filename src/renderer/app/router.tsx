import { create } from 'zustand';

export type ViewEntry = { view: string; params?: unknown };

type RouterState = {
  stack: ViewEntry[];
  push: (view: string, params?: unknown) => void;
  pop: () => void;
  replace: (view: string, params?: unknown) => void;
  navigate: (view: string) => void;
};

export const useRouter = create<RouterState>((set) => ({
  stack: [{ view: 'home' }],
  push: (view, params) => set((s) => ({ stack: [...s.stack, { view, params }] })),
  pop: () => set((s) => ({ stack: s.stack.length > 1 ? s.stack.slice(0, -1) : s.stack })),
  replace: (view, params) => set((s) => ({ stack: [...s.stack.slice(0, -1), { view, params }] })),
  // top-level tab switch: reset the stack so nav never accumulates history
  navigate: (view) => set({ stack: [{ view }] }),
}));