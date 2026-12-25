import { createContext, useContext, type ReactNode } from 'react';

import { useTheme } from '../../hooks/useTheme';
import { GROUNDS, PAGE, type Ground, type Roles } from '../../theme/grounds';

/** `page` is ink, or paper in light mode. Every other colour is the same in both. */
export type GroundName = Ground | 'page';

const GroundContext = createContext<GroundName>('page');

/** The colours of whatever this stands on. */
export function useGround(): Roles {
  return useRolesOf(useContext(GroundContext));
}

export function useRolesOf(on: GroundName): Roles {
  const { isDark } = useTheme();
  return on === 'page' ? (isDark ? PAGE.dark : PAGE.light) : GROUNDS[on];
}

/** Everything inside takes the colours that belong on `on`. It draws nothing itself. */
export function On({ on, children }: { on: GroundName; children: ReactNode }) {
  return <GroundContext.Provider value={on}>{children}</GroundContext.Provider>;
}
