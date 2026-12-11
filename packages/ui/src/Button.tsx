import type { ComponentProps } from 'react';

type Props = ComponentProps<'button'> & { primary?: boolean };

export function Button({ primary, className, type = 'button', ...rest }: Props) {
  const classes = ['button', primary && 'button-primary', className].filter(Boolean).join(' ');
  return <button type={type} className={classes} {...rest} />;
}
