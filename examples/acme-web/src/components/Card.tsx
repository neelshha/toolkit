/** Surface for grouped content. */
export function Card({ padding = 'md', children }) {
  return <div className={`card card-${padding}`}>{children}</div>;
}
