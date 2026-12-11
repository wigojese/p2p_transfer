type Props = {
  /** Bytes verified by the receiver. Never an estimate. */
  done: number;
  total: number;
  /** Paused or reconnecting: the next cells show as held, not moving. */
  held?: boolean;
  /** Spoken value, for example "62 percent, 184.6 of 299.2 gigabytes". */
  valueText: string;
};

const CELLS = 150;
const NEXT = 2;

export function ProgressMap({ done, total, held = false, valueText }: Props) {
  const fraction = total > 0 ? Math.min(Math.max(done / total, 0), 1) : 0;
  // Round down, so the map is never full before the transfer is.
  const checked = Math.floor(fraction * CELLS);
  return (
    <div
      className="progress-map"
      role="progressbar"
      aria-label="Transfer progress"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.floor(fraction * 100)}
      aria-valuetext={valueText}
    >
      {Array.from({ length: CELLS }, (_, i) => (
        <i
          key={i}
          data-cell={
            i < checked ? 'checked' : i < checked + NEXT ? (held ? 'held' : 'moving') : 'left'
          }
        />
      ))}
    </div>
  );
}
