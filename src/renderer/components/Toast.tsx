/** Transient message (failover notices, errors). Auto-shown by the caller. */
export function Toast({ message }: { message: string | null }) {
  if (!message) return null;
  return (
    <div className="toast" data-testid="toast" role="status">
      {message}
    </div>
  );
}