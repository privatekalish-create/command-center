export function SkeletonLine({ className = 'h-3 w-full' }: { className?: string }) {
  return <div className={`rounded-md cc-skeleton ${className}`} aria-hidden="true" />;
}

export function SkeletonCard({ lines = 3, className = '' }: { lines?: number; className?: string }) {
  return (
    <div
      className={`p-4 rounded-xl border space-y-2.5 ${className}`}
      style={{
        backgroundColor: 'var(--bg-panel)',
        borderColor: 'var(--border-subtle)',
      }}
      aria-hidden="true"
    >
      <SkeletonLine className="h-3.5 w-2/5" />
      {Array.from({ length: lines }).map((_, i) => (
        <SkeletonLine
          key={i}
          className={`h-2.5 ${i === lines - 1 ? 'w-3/5' : 'w-full'}`}
        />
      ))}
    </div>
  );
}
