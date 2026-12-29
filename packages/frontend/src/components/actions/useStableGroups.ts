import { useRef } from 'react';
import { keepPlaces, type Group } from './listModel';

/** While `held`, nothing on screen moves. `view` names what is looked at: another view starts over. */
export function useStableGroups(next: Group[], held: boolean, view: string): Group[] {
  const shown = useRef({ view, groups: next });
  // Doing this twice for the same input gives the same result, so it can be done while drawing.
  const groups = held && shown.current.view === view ? keepPlaces(shown.current.groups, next) : next;
  shown.current = { view, groups };
  return groups;
}
