import type { ReactNode } from 'react';

interface Group<T> { key: string; label: string; items: T[]; /** A last line about what is not shown. */ more?: string; }
interface Props<T> {
  id: string;
  label: string;
  groups: Group<T>[];
  renderItem: (item: T) => ReactNode;
  className?: string;
  groupClassName?: string;
  moreClassName?: string;
}

export function SearchResultList<T>({ id, label, groups, renderItem, className, groupClassName, moreClassName }: Props<T>) {
  return <div id={id} role="listbox" aria-label={label} className={className}>
    {groups.filter(group => group.items.length > 0).map(group => <div role="group" aria-labelledby={`${id}-${group.key}`} key={group.key}>
      <div id={`${id}-${group.key}`} role="presentation" className={groupClassName}>{group.label}</div>
      {group.items.map(renderItem)}
      {group.more && <div role="presentation" className={moreClassName}>{group.more}</div>}
    </div>)}
  </div>;
}
