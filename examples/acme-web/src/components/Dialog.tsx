/** Modal dialog. Appears in place; only the backdrop fades. Focus returns to the trigger on close. */
interface DialogProps {
  open: boolean;
  title: string;
  onClose: () => void;
  children: React.ReactNode;
}
export function Dialog({ open, title, onClose, children }: DialogProps) {
  if (!open) return null;
  return <dialog open aria-label={title} onCancel={onClose}>{children}</dialog>;
}
