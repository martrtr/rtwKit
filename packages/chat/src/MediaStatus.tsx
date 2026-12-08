export function MediaStatus({ text, label }: { text: string; label?: string }) {
  return <span className="attachment-status" role="status">
    {label && <span className="attachment-status-label">{label}</span>}{text}
  </span>;
}
