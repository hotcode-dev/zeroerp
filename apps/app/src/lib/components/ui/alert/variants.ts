import { tv, type VariantProps } from "tailwind-variants";

export const alertVariants = tv({
  base: "grid gap-0.5 rounded-lg border px-2.5 py-2 text-left text-sm has-data-[slot=alert-action]:relative has-data-[slot=alert-action]:pr-18 has-[>svg]:grid-cols-[auto_1fr] has-[>svg]:gap-x-2 *:[svg]:row-span-2 *:[svg]:translate-y-0.5 *:[svg]:text-current *:[svg:not([class*='size-'])]:size-4 group/alert relative w-full",
  variants: {
    variant: {
      default: "bg-card text-card-foreground",
      destructive:
        "border-destructive/30 bg-destructive/8 text-destructive *:data-[slot=alert-description]:text-destructive/90 *:[svg]:text-current",
      warning:
        "border-warning/35 bg-warning-surface text-warning-ink *:data-[slot=alert-description]:text-warning-ink/90 *:[svg]:text-current",
      success:
        "border-success/30 bg-success-surface text-success-ink *:data-[slot=alert-description]:text-success-ink/90 *:[svg]:text-current",
    },
  },
  defaultVariants: {
    variant: "default",
  },
});

export type AlertVariant = VariantProps<typeof alertVariants>["variant"];
