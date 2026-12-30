import type { AddReferenceBody } from '@azito/contract';
import { useHeldStill } from '../../../hooks/useHeldStill';
import { useKeptPlaces } from '../../../hooks/useKeptPlaces';
import { pressValue, usePressGuard } from '../../../hooks/usePressGuard';
import { OWN_GUARD } from '../../../hooks/usePressedTarget';
import { VisibleText } from '../../ui';
import { ListRow } from '../../ui/ListRow';

export interface PickerChoice {
  key: string;
  title: string;
  note: string;
  body: AddReferenceBody;
}

interface ReferencePickerProps {
  choices: PickerChoice[];
  /** What was searched for: another one starts the list over. */
  view: string;
  disabled: boolean;
  onPick: (body: AddReferenceBody) => void;
}

/** The pages or threads to choose from. A row does not change into another one under the finger. */
export default function ReferencePicker({ choices, view, disabled, onPick }: ReferencePickerProps) {
  const { still, handlers: hold } = useHeldStill();
  const guard = usePressGuard(() => {});
  const groups = useKeptPlaces([{ id: 'choices', rows: choices.map((choice) => ({ ...choice, gone: false })) }], still, view);
  return (
    <div className="reference-picker" {...{ [OWN_GUARD]: true }} {...hold}
      onPointerDownCapture={(event) => { hold.onPointerDownCapture(); guard.handlers.onPointerDownCapture(event); }}
      onPointerCancelCapture={guard.handlers.onPointerCancelCapture} onKeyDownCapture={guard.handlers.onKeyDownCapture}
      onClickCapture={guard.handlers.onClickCapture}
    >
      <ul className="references-list">
        {(groups[0]?.rows ?? []).map((row) => (
          <ListRow
            key={row.key}
            size="sm"
            title={<span className="reference-title"><VisibleText text={row.title} /></span>}
            description={row.note}
            disabled={disabled || row.gone}
            onClick={() => onPick(row.body)}
            buttonProps={{ 'data-press': pressValue('pick', row.key) }}
          />
        ))}
      </ul>
    </div>
  );
}
