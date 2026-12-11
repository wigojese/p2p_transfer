// Plain pages about the product. They describe the design; transfers are not built yet.
import { Button } from '@passage/ui';
import type { ReactNode } from 'react';
import { Link } from './router';

const NOT_BUILT = 'Sending and receiving don’t work yet. This describes how they are designed.';

function Page({ title, lede, children }: { title: string; lede: string; children: ReactNode }) {
  return (
    <>
      <h1 tabIndex={-1}>{title}</h1>
      <p className="lede-text">{lede}</p>
      <p className="note">{NOT_BUILT}</p>
      {children}
    </>
  );
}

function Table({ head, rows }: { head: string[]; rows: string[][] }) {
  return (
    <table className="facts">
      <thead>
        <tr>
          {head.map((name) => (
            <th key={name} scope="col">
              {name}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map(([first, ...rest]) => (
          <tr key={first}>
            <th scope="row">{first}</th>
            {rest.map((cell, i) => (
              // The column name travels with the cell when the table stacks on phones.
              <td key={head[i + 1]} data-label={head[i + 1]}>
                {cell}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export const Privacy = () => (
  <Page
    title="Who can see what"
    lede="Your files go between the two devices, encrypted. This does not make you anonymous."
  >
    <Table
      head={['Who', 'Can see', 'Never gets']}
      rows={[
        [
          'The other person',
          'Your IP address. From the Windows app, your local network address too. The files you send them.',
          'Your other files',
        ],
        [
          'Our connection server',
          'Both IP addresses, when you connected, roughly how many setup messages passed',
          'File names, sizes, contents, the link’s secret',
        ],
        [
          'Website host',
          'Your IP address and browser when you load the page',
          'The part of the link after #, your files',
        ],
        ['Address helper (STUN, Cloudflare)', 'Your IP address', 'Anything about the transfer'],
        ['Where you share the link', 'The whole link, enough to receive the files', 'Nothing more'],
      ]}
    />
    <h2>In a browser, you trust this website’s code</h2>
    <p>
      The page you load handles your link and files. The Windows app does not depend on that for
      sending.
    </p>
    <h2>No relay</h2>
    <p>If the two networks don’t allow a direct connection, nothing is sent.</p>
  </Page>
);

export const Download = () => (
  <Page title="Passage for Windows" lede="For sending large files and folders on Windows 11.">
    <ul className="plain">
      <li>Sends in the background and tells you when it’s done.</li>
      <li>Continues after the app or the computer restarts.</li>
      <li>Reads only the files you pick.</li>
    </ul>
    <h2>Windows may warn you</h2>
    <p>
      The installer is not code-signed yet, so Windows may say the publisher is unknown. A public
      release is planned to be signed.
    </p>
    <p>
      <Button disabled>No app to download yet</Button>
    </p>
  </Page>
);

export const Compatibility = () => (
  <Page title="What works where" lede="What the first version aims to support.">
    <Table
      head={['Where', 'Sending', 'Receiving large files']}
      rows={[
        ['Windows 11 app', 'Planned', 'Not planned for the first version'],
        ['Chrome or Edge on a computer', 'Planned, basic', 'Planned'],
        ['Firefox or Safari', 'Not tested', 'Not promised'],
        ['Phones and tablets', 'Not offered', 'Not tested'],
      ]}
    />
    <p>
      Receiving a large file needs a browser that can save straight into a folder.{' '}
      <Link to="/r">Receive with a link</Link>
    </p>
  </Page>
);
