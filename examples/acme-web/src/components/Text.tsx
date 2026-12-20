/** Body text with tone. Never set text colour directly. */
interface TextProps {
  tone?: 'default' | 'secondary';
  as?: 'p' | 'span';
  children: React.ReactNode;
}
export function Text({ tone = 'default', as: Tag = 'p', children }: TextProps) {
  return <Tag className={`text text-${tone}`}>{children}</Tag>;
}
