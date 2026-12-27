import * as React from 'react';
import { cn } from '@/lib/utils';

export function Card({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn(
        'rounded-2xl border border-white/10 bg-stadium-900/85 backdrop-blur-sm shadow-lg shadow-black/25',
        className,
      )}
      {...props}
    />
  );
}

export function CardHeader({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return <div className={cn('flex items-center justify-between gap-2 px-4 pt-4 pb-2', className)} {...props} />;
}

export function CardTitle({ className, ...props }: React.HTMLAttributes<HTMLHeadingElement>) {
  return <h2 className={cn('text-sm font-semibold tracking-wide text-slate-100', className)} {...props} />;
}

export function CardContent({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return <div className={cn('px-4 pb-4', className)} {...props} />;
}

export function Badge({
  className,
  variant = 'default',
  ...props
}: React.HTMLAttributes<HTMLSpanElement> & {
  variant?: 'default' | 'live' | 'muted' | 'warn' | 'danger' | 'accent';
}) {
  const styles = {
    default: 'bg-stadium-700 text-slate-200 border-white/10',
    live: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40',
    muted: 'bg-white/5 text-slate-400 border-white/10',
    warn: 'bg-amber-500/15 text-amber-300 border-amber-500/40',
    danger: 'bg-rose-500/15 text-rose-300 border-rose-500/40',
    accent: 'bg-sky-500/15 text-sky-300 border-sky-500/40',
  };
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-semibold tracking-wide',
        styles[variant],
        className,
      )}
      {...props}
    />
  );
}

export const Input = React.forwardRef<HTMLInputElement, React.InputHTMLAttributes<HTMLInputElement>>(
  ({ className, ...props }, ref) => (
    <input
      ref={ref}
      className={cn(
        'h-10 w-full rounded-lg border border-white/15 bg-stadium-950/90 px-3 text-sm text-slate-100 placeholder:text-slate-500 focus:border-pitch-500 focus:outline-none focus:ring-2 focus:ring-pitch-500/30 disabled:opacity-50',
        className,
      )}
      {...props}
    />
  ),
);
Input.displayName = 'Input';
