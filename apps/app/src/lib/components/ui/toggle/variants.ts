import { tv, type VariantProps } from "tailwind-variants";

export const toggleVariants = tv({
  base: "hover:text-foreground aria-pressed:bg-muted focus-visible:border-ring focus-visible:ring-ring/50 focus-visible:outline-2 focus-visible:outline-ring aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 aria-invalid:border-destructive data-[state=on]:bg-background data-[state=on]:text-foreground data-[state=on]:shadow-xs gap-1 rounded-md text-sm font-medium transition-[transform,background-color,color,border-color,box-shadow] duration-150 ease-[var(--ease-out)] [&_svg:not([class*='size-'])]:size-4 group/toggle inline-flex items-center justify-center whitespace-nowrap hover:bg-muted focus-visible:ring-[3px] disabled:pointer-events-none disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 cursor-pointer",
  variants: {
    variant: {
      default: "bg-transparent",
      outline: "border-input hover:bg-muted border bg-transparent",
    },
    size: {
      default: "h-11 sm:h-8 min-w-8 px-3",
      sm: "h-11 sm:h-7 min-w-8 rounded-[min(var(--radius-md),12px)] px-3 text-xs [&_svg:not([class*='size-'])]:size-3.5",
      lg: "h-11 sm:h-9 min-w-9 px-3",
    },
  },
  defaultVariants: {
    variant: "default",
    size: "default",
  },
});

export type ToggleVariant = VariantProps<typeof toggleVariants>["variant"];
export type ToggleSize = VariantProps<typeof toggleVariants>["size"];
export type ToggleVariants = VariantProps<typeof toggleVariants>;
