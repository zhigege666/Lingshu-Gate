import * as React from "react"
import { cva, type VariantProps } from "class-variance-authority"
import { cn } from "@/lib/utils"

const badgeVariants = cva("gate-badge inline-flex items-center gap-1.5 whitespace-nowrap [&>svg]:size-3.5 [&>svg]:shrink-0 rounded-[var(--radius-pill)] border px-2 py-0.5 text-[12px] font-medium leading-[1.35] transition-colors", {
  variants: {
    variant: {
      default: "border-transparent bg-primary text-primary-foreground",
      secondary: "border-border/80 bg-secondary text-secondary-foreground",
      outline: "border-border bg-card/60 text-foreground",
      success: "border-success/25 bg-success/10 text-[hsl(var(--success))]",
      warning: "border-warning/30 bg-warning/10 text-[hsl(var(--warning))]",
      danger: "border-destructive/30 bg-destructive/10 text-[hsl(var(--destructive))]",
    },
  },
  defaultVariants: { variant: "secondary" },
})

export interface BadgeProps extends React.HTMLAttributes<HTMLDivElement>, VariantProps<typeof badgeVariants> {}

export function Badge({ className, variant, ...props }: BadgeProps) {
  return <div className={cn(badgeVariants({ variant }), className)} {...props} />
}
