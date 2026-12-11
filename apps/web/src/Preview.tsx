import { Button, ProgressMap } from '@passage/ui';

/** Development preview of the shared components. The numbers are fixed samples. */
export default function Preview() {
  return (
    <div className="preview">
      <h1>Components</h1>
      <p>Sample values. This is not a transfer.</p>
      <div className="preview-row">
        <Button primary>Primary</Button>
        <Button>Secondary</Button>
        <Button disabled>Unavailable</Button>
      </div>
      <ProgressMap done={62} total={100} valueText="Sample: 62 percent" />
      <ProgressMap done={62} total={100} held valueText="Sample: paused at 62 percent" />
    </div>
  );
}
