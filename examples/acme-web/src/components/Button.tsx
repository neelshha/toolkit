/** Pill button. Use one accent button per view; ink is the default primary. */
interface ButtonProps {
  variant?: 'primary' | 'accent' | 'ghost'; // accent: once per screen
  size?: 'sm' | 'md';
  children: React.ReactNode;
  onClick?: () => void;
}
export function Button({ variant = 'primary', size = 'md', children, onClick }: ButtonProps) {
  return <button className={`btn btn-${variant} btn-${size}`} onClick={onClick}>{children}</button>;
}
