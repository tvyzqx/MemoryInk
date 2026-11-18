import type { PageTemplate } from '@memoryink/core';

interface PageTemplatePreviewProps {
  template: PageTemplate;
  width?: number;
  height?: number;
  /** Scale to the container width (keeps the aspect ratio) */
  fluid?: boolean;
}

const SLOT_COLORS: Record<string, string> = {
  image: 'var(--color-primary)',
  text: 'var(--color-text-muted)',
  decoration: 'var(--color-border)',
};

const SLOT_OPACITY: Record<string, number> = {
  image: 0.25,
  text: 0.15,
  decoration: 0.1,
};

/**
 * Renders a schematic SVG preview of a page template's slot layout.
 * Slots are drawn as semi-transparent rectangles with icons.
 */
export function PageTemplatePreview({ template, width = 120, height = 90, fluid = false }: PageTemplatePreviewProps) {
  const scale = (v: number, dim: number) => (v / 100) * dim;

  return (
    <svg
      width={fluid ? '100%' : width}
      height={fluid ? undefined : height}
      viewBox={`0 0 ${width} ${height}`}
      style={{
        ...(fluid ? { height: 'auto' } : {}),
        border: '1px solid var(--color-border)',
        borderRadius: '3px',
        background: 'var(--color-surface)',
        display: 'block',
        flexShrink: 0,
      }}
      aria-label={`Vorschau: ${template.name}`}
    >
      {template.slots.map((slot) => {
        const x = scale(slot.x, width);
        const y = scale(slot.y, height);
        const w = scale(slot.width, width);
        const h = scale(slot.height, height);
        const color = SLOT_COLORS[slot.type] ?? SLOT_COLORS.image!;
        const opacity = SLOT_OPACITY[slot.type] ?? 0.2;
        const cx = x + w / 2;
        const cy = y + h / 2;

        return (
          <g key={slot.id} transform={slot.rotation ? `rotate(${slot.rotation} ${cx} ${cy})` : undefined}>
            <rect
              x={x}
              y={y}
              width={w}
              height={h}
              fill={color}
              fillOpacity={opacity}
              stroke={color}
              strokeOpacity={0.6}
              strokeWidth={0.75}
              rx={1}
            />
            {/* Icon for slot type */}
            {slot.type === 'image' && w > 12 && h > 8 && (
              <text
                x={cx}
                y={cy + 3}
                textAnchor="middle"
                fontSize={Math.min(10, h * 0.4)}
                fill={color}
                fillOpacity={0.8}
              >
                ▣
              </text>
            )}
            {slot.type === 'text' && w > 12 && h > 6 && (
              <text
                x={cx}
                y={cy + 3}
                textAnchor="middle"
                fontSize={Math.min(9, h * 0.4)}
                fill={color}
                fillOpacity={0.8}
              >
                T
              </text>
            )}
          </g>
        );
      })}
    </svg>
  );
}
